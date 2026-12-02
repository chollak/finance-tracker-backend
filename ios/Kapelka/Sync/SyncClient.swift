import Foundation
import os

/// Why a synchronisation did not bring the copy up to the server (#481).
enum SyncFailure: Error, Equatable, Sendable {
    /// No server address yet.
    case notConfigured
    /// No session, or the server ended it (401, 403 `ACCESS_NOT_ALLOWED`): the copy stays and waits for the sign-in.
    case signedOut
    /// Whose the session is is not known yet (a session from before #467): nothing is written until it is.
    case noAccount
    /// The server has no `/api/sync` (404): no copy, and edits go only with a connection (раздел 3).
    case unsupported
    /// No answer to go by, for the queue's reasons (`QueueWait`).
    case later(QueueWait)
    /// 429: not before `Retry-After`.
    case busy(after: TimeInterval)
    /// Another 4xx: the server refused the request itself.
    case refused
    /// The copy could not be read or written: before the first unlock, or SQLite refused.
    case store
}

/// `GET /api/sync` with the session of the sign-in through the bot (`ios-offline-sync.md`, «Маршрут»). The Shortcut
/// token does not open it.
struct SyncClient: Sendable {
    /// A page of 500 rows is read on the PC in milliseconds; 30 s covers a sleeping Wi-Fi without freezing the screen.
    static let timeout: TimeInterval = 30
    static let pageLimit = 500

    private static let logger = Logger(subsystem: "kapelka", category: "sync-client")

    let configuration: @Sendable () -> RecordsAccess?
    let transport: any HTTPTransport
    /// The server no longer takes the session (401, 403 `ACCESS_NOT_ALLOWED`): the app forgets it if it is still the
    /// one on the phone (#467). The copy stays.
    var signedOut: @Sendable (_ session: String) async -> Void = { _ in }

    /// The page after `since`. `epoch` goes with every cursor past 0: without it the server answers `reset`.
    func page(since: Int, epoch: String?, limit: Int = pageLimit, access: RecordsAccess) async throws(SyncFailure) -> SyncPage {
        guard let session = access.session else { throw .signedOut }
        var query = [URLQueryItem(name: "since", value: String(since)), URLQueryItem(name: "limit", value: String(limit))]
        if since > 0, let epoch {
            query.append(URLQueryItem(name: "epoch", value: epoch))
        }
        var request = URLRequest(url: access.baseURL.appending(path: "api/sync").appending(queryItems: query))
        request.httpMethod = "GET"
        request.timeoutInterval = Self.timeout
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.send(.session, value: session)

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await transport.data(for: request)
        } catch {
            Self.logger.info("Sync: no answer, \(error.localizedDescription, privacy: .public)")
            throw .later(QueueWait.of(error))
        }
        guard let http = response as? HTTPURLResponse else { throw .later(.noAnswer) }
        Self.logger.info("Sync since \(since, privacy: .public): HTTP \(http.statusCode, privacy: .public)")
        guard (200..<300).contains(http.statusCode) else {
            let failure = Self.failure(http, body: data)
            if failure == .signedOut {
                await signedOut(session)
            }
            throw failure
        }
        guard let envelope = try? JSONDecoder().decode(Envelope.self, from: data), envelope.success else {
            Self.logger.error("Sync: the answer is not readable")
            throw .later(.noAnswer)
        }
        return envelope.data
    }

    static func failure(_ response: HTTPURLResponse, body: Data) -> SyncFailure {
        switch response.statusCode {
        // A server from before `/api/sync`, or not Kapelka at the address: no copy either way
        case 404:
            return .unsupported
        case 429:
            let seconds = response.value(forHTTPHeaderField: "Retry-After").flatMap(TimeInterval.init)
            let bounded = seconds.flatMap { $0.isFinite ? $0 : nil } ?? CaptureClient.defaultRetryAfter
            return .busy(after: min(max(bounded, 0), CaptureClient.maxRetryAfter))
        default:
            switch RecordsClient.failure(status: response.statusCode, body: body, editsRecord: false) {
            case .signedOut: return .signedOut
            case .refused: return .refused
            case let .later(wait): return .later(wait)
            case .notConfigured, .recordGone, .categoryGone, .copyUnavailable, .noCopy: return .later(.noAnswer)
            }
        }
    }
}

private struct Envelope: Decodable {
    let success: Bool
    let data: SyncPage
}
