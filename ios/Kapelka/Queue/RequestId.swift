import Foundation

/// The request's id (#799, the iOS half of #708): every request of the app carries its own `X-Request-Id` — 16 hex, as
/// the Mini App's — and the server logs it and answers with it (`requestIdMiddleware.ts`). A failure the server
/// answered shows it as «Номер запроса: …», so a screenshot finds the log line in Better Stack.
enum RequestId {
    static let header = "X-Request-Id"

    /// 16 lowercase hex characters.
    static func make() -> String {
        String(format: "%016llx", UInt64.random(in: .min ... .max))
    }

    /// What the card shows under a server error.
    static func line(_ id: String) -> String {
        "Номер запроса: \(id)"
    }
}

/// The id of the last request the server answered with a 5xx, for the
/// screen that says «Сервер ответил ошибкой». In memory only: after a relaunch there is none to show.
final class FailedRequests: @unchecked Sendable {
    static let shared = FailedRequests()
    /// An older error is not the one on screen.
    static let freshFor: TimeInterval = 15 * 60

    private let lock = NSLock()
    private var last: (id: String, at: Date)?

    func record(_ id: String, at date: Date = Date()) {
        lock.withLock { last = (id, date) }
    }

    /// The last failed request's id, when it is recent.
    func latest(now: Date = Date()) -> String? {
        lock.withLock {
            guard let last, now.timeIntervalSince(last.at) < Self.freshFor else { return nil }
            return last.id
        }
    }
}

/// Puts `X-Request-Id` on every request that has none and keeps the id of an answer that is a server error. The id the
/// server answers with wins: it is the one in its log.
struct RequestIdTransport: HTTPTransport {
    let inner: any HTTPTransport
    var failures: FailedRequests = .shared

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        var request = request
        let sent = request.value(forHTTPHeaderField: RequestId.header) ?? RequestId.make()
        request.setValue(sent, forHTTPHeaderField: RequestId.header)
        let (data, response) = try await inner.data(for: request)
        if let http = response as? HTTPURLResponse, Self.isServerError(http.statusCode) {
            failures.record(http.value(forHTTPHeaderField: RequestId.header) ?? sent)
        }
        return (data, response)
    }

    /// Only 5xx: a 4xx is the app's own path (a record gone, a field refused) and would hide the failure worth showing.
    static func isServerError(_ status: Int) -> Bool {
        status >= 500
    }
}
