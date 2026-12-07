import Foundation
import os

/// One report of `POST /api/client-errors` (#704, #747): what the server keeps of an error a client caught. It goes the
/// way the server's own errors go — the journal, the alert to the admins, the error tracker — so the phone holds no key
/// of the tracker. Never a sum, a record or a word the user wrote: the kind of failure, its codes and the call stack.
struct ClientErrorReport: Encodable, Equatable, Sendable {
    enum Kind: String, Encodable, Sendable {
        case error
    }

    var platform = "ios"
    let kind: Kind
    /// `Crash`, `Hang`: the server groups the alerts by it.
    let name: String
    let message: String
    let stack: String?
    let appVersion: String?
}

/// Sends `ClientErrorReport`s with the session of the sign-in through the bot (#454): the route is for signed-in users.
/// Without a session or a connection a report is lost — MetricKit hands a diagnostic over once, and an error tracker
/// wants the new ones, not a backlog. Logs carry the status only.
struct ClientErrorClient: Sendable {
    static let timeout: TimeInterval = 20
    static let path = "api/client-errors"

    private static let logger = Logger(subsystem: "kapelka", category: "client-errors")

    let configuration: @Sendable () -> RecordsAccess?
    let transport: any HTTPTransport

    /// Whether the server took the report.
    @discardableResult
    func send(_ report: ClientErrorReport) async -> Bool {
        guard let access = configuration(), let session = access.session,
              let body = try? JSONEncoder().encode(report) else { return false }
        var request = URLRequest(url: access.baseURL.appending(path: Self.path))
        request.httpMethod = "POST"
        request.timeoutInterval = Self.timeout
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        request.send(.session, value: session)
        do {
            let (_, response) = try await transport.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            Self.logger.info("Client error report: HTTP \(status, privacy: .public)")
            return (200..<300).contains(status)
        } catch {
            Self.logger.info("Client error report: no answer")
            return false
        }
    }
}
