import Foundation
import os

/// What one attempt to send an operation of the session ended with (`ios-offline-sync.md`, раздел 3, «Ответы»).
enum OperationOutcome: Equatable, Sendable {
    /// Done: the record as the server has it now (`nil` for a deletion) and, for an edit, the groups it kept.
    case done(CopyRecord?, conflicts: [EditConflict])
    /// 400, 404, 403 other than `ACCESS_NOT_ALLOWED` (`AUTHORIZATION_ERROR` on another account's record): a repeat
    /// changes nothing. The reason in the words of «Записи».
    case rejected(String)
    /// No session, its account not known, or the server ended it (401, 403 `ACCESS_NOT_ALLOWED`): the session's
    /// operations wait for the sign-in; phrases go on.
    case waitForSession
    /// Made over the copy of another account: never sent.
    case notOwner
    /// No network, timeout, 5xx, 429: the same request next time.
    case retryLater(after: TimeInterval?, wait: QueueWait)
    /// No server address yet.
    case notConfigured
}

protocol OperationSending: Sendable {
    func send(_ operation: RecordOperation) async -> OperationOutcome
}

/// No operations: a queue built without them (the tests of phrases).
struct NoOperations: OperationSending {
    func send(_ operation: RecordOperation) async -> OperationOutcome { .notConfigured }
}

/// `PUT /api/transactions/:id` with `expected`, `DELETE` and `POST …/restore` with the session (раздел 3).
struct OperationClient: OperationSending {
    private static let logger = Logger(subsystem: "kapelka", category: "operation-client")

    let configuration: @Sendable () -> RecordsAccess?
    let transport: any HTTPTransport
    /// The server ended the session the request went with: forgotten if it is still the one on the phone (#467).
    var signedOut: @Sendable (_ session: String) async -> Void = { _ in }

    func send(_ operation: RecordOperation) async -> OperationOutcome {
        guard let access = configuration() else { return .notConfigured }
        guard let session = access.session, let account = access.account else { return .waitForSession }
        guard account == operation.owner else { return .notOwner }
        let request = Self.request(operation, to: access.baseURL, session: session)
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await transport.data(for: request)
        } catch {
            Self.logger.info("Operation \(operation.name, privacy: .public): no answer, \(error.localizedDescription, privacy: .public)")
            return .retryLater(after: nil, wait: QueueWait.of(error))
        }
        guard let http = response as? HTTPURLResponse else { return .retryLater(after: nil, wait: .noAnswer) }
        Self.logger.info("Operation \(operation.name, privacy: .public): HTTP \(http.statusCode, privacy: .public)")
        if (200..<300).contains(http.statusCode) {
            return Self.done(operation, body: data)
        }
        if http.statusCode == 429 {
            guard case let .busy(after) = SyncClient.failure(http, body: data) else { return .retryLater(after: nil, wait: .busy) }
            return .retryLater(after: after, wait: .busy)
        }
        let failure = RecordsClient.failure(status: http.statusCode, body: data, editsRecord: true)
        switch failure {
        case .signedOut:
            await signedOut(session)
            return .waitForSession
        case .recordGone where operation.action == .delete:
            // Deleted already: what the deletion asked for is so (раздел 3, таблица)
            return .done(nil, conflicts: [])
        case .recordGone, .categoryGone, .refused:
            return .rejected(failure.reason)
        case let .later(wait):
            return .retryLater(after: nil, wait: wait)
        case .notConfigured:
            return .notConfigured
        // Not an answer of the server
        case .copyUnavailable, .noCopy:
            return .retryLater(after: nil, wait: .noAnswer)
        }
    }

    private static func done(_ operation: RecordOperation, body: Data) -> OperationOutcome {
        if operation.action == .delete {
            return .done(nil, conflicts: [])
        }
        guard let envelope = try? JSONDecoder().decode(Envelope.self, from: body), envelope.success else {
            // Not Kapelka's answer: a login page or a proxy; the same body next time is safe
            return .retryLater(after: nil, wait: .noAnswer)
        }
        return .done(envelope.data.record, conflicts: envelope.data.conflicts)
    }

    static func request(_ operation: RecordOperation, to baseURL: URL, session: String) -> URLRequest {
        let record = baseURL.appending(path: "api/transactions").appending(component: operation.recordId)
        var request: URLRequest
        switch operation.action {
        case let .edit(edit):
            request = URLRequest(url: record)
            request.httpMethod = "PUT"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONEncoder().encode(EditBody(edit))
        case .delete:
            request = URLRequest(url: record)
            request.httpMethod = "DELETE"
        case .restore:
            request = URLRequest(url: record.appending(path: "restore"))
            request.httpMethod = "POST"
        }
        request.timeoutInterval = RecordsClient.timeout
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.send(.session, value: session)
        return request
    }
}

extension RecordOperation {
    /// For the log: never ids or values.
    var name: String {
        switch action {
        case .edit: "edit"
        case .delete: "delete"
        case .restore: "restore"
        }
    }
}

/// `{ ...changes, expected: {...} }`: the changed fields at the top, as `PUT` has always read them.
private struct EditBody: Encodable {
    let edit: CopyEdit

    init(_ edit: CopyEdit) {
        self.edit = edit
    }

    private struct Key: CodingKey {
        let stringValue: String
        var intValue: Int? { nil }
        init(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: Key.self)
        for (field, value) in edit.changes {
            try container.encode(value, forKey: Key(stringValue: field.rawValue))
        }
        try container.encode(edit.expected, forKey: Key(stringValue: "expected"))
    }
}

private struct Envelope: Decodable {
    struct Answer: Decodable {
        let record: CopyRecord?
        let conflicts: [EditConflict]

        private enum CodingKeys: String, CodingKey {
            case conflicts
        }

        init(from decoder: any Decoder) throws {
            record = try? CopyRecord(from: decoder)
            let container = try decoder.container(keyedBy: CodingKeys.self)
            conflicts = (try? container.decodeIfPresent([EditConflict].self, forKey: .conflicts)) ?? []
        }
    }

    let success: Bool
    let data: Answer
}
