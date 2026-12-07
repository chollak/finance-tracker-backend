import Foundation
import os

/// Why a step of the statement did not go through (#628). The statement works only with the server at hand: nothing
/// waits in the queue, the screen says why and the user tries again.
enum StatementFailure: Error, Equatable, Sendable {
    case notConfigured
    /// No session, or the server ended it: sign in through the bot again (#454).
    case signedOut
    /// No answer to go by: no network, the PC asleep, 5xx, 429 — `QueueWait`.
    case later(QueueWait)
    /// 400 `STATEMENT_UNREADABLE`: `not_xlsx`, `too_large`, `unknown_format`, `no_header` — or a newer reason.
    case unreadable(reason: String?)
    /// Over 5 MB: refused by the phone before sending, or 413.
    case tooLarge
    /// 409 of the commit: the operation was taken otherwise by an earlier load — `taken_as_record`, `taken_as_move`,
    /// `in_two_moves` (`statement-import.md`, «`statement_imports` и повтор»).
    case conflict(reason: String, externalId: String)
    /// 404 `resource: account`: an account chosen for a card is gone or not the user's.
    case accountGone
    /// 400 `VALIDATION_ERROR` on an account (`field`: `accountId`, `currency`, `moves[i].fromAccountId|toAccountId`): the
    /// account was hidden or is not in сум — hidden or changed since the copy on the phone was read (#639).
    case accountUnusable
    /// Any other 4xx: the server refused the request itself.
    case refused

    var message: String {
        switch self {
        case .notConfigured: "Укажите адрес сервера в настройках Kapelka"
        case .signedOut: "Нужно войти через Telegram — во вкладке «Записи»"
        case .later(.offline): "Нет связи с сервером. Сверка по выписке работает только при связи — попробуйте, когда она будет"
        case .later(.noAnswer): "Сервер не ответил — попробуйте ещё раз"
        case .later(.busy): "Сервер просит подождать — попробуйте через минуту"
        case .later(.serverError): "Сервер ответил ошибкой — попробуйте ещё раз"
        case .unreadable("not_xlsx"?): "Не прочитал: это не файл Excel (xlsx)"
        case .unreadable("too_large"?): "Не прочитал: в файле слишком много строк"
        case .unreadable("unknown_format"?): "Не прочитал: это не выписка TBC и не выгрузка Payme"
        case .unreadable("no_header"?): "Не прочитал: в выписке нет строки с названиями колонок"
        case .unreadable: "Не прочитал этот файл"
        case .tooLarge: "Файл больше 5 МБ — выгрузите выписку за меньший срок"
        case .conflict: "Операция выписки уже записана по-другому"
        case .accountGone: "Счёт одной из карт удалён или скрыт — выберите другой"
        case .accountUnusable: "Счёт скрыт или не в сумах — выберите другой"
        case .refused: "Сервер не принял запрос"
        }
    }

    /// The same failure said of a bank's receipt (#629): what Kapelka reads, and that the receipt stays on the screen.
    var receiptMessage: String {
        switch self {
        case .later(.offline): "Нет связи с сервером — чек сохранён на телефоне: уйдёт при следующем открытии или по «Повторить»"
        case .unreadable("unknown_format"?): "Не узнал чек: Kapelka читает чеки TBC, Payme, Uzum и Alif"
        case .unreadable("incomplete"?): "Не прочитал чек целиком: нет суммы, времени или карты — поделитесь PDF или снимком почётче"
        case .unreadable: "Не прочитал этот чек"
        default: message
        }
    }
}

/// `POST /api/statements/parse`, `/review` and `/commit` with the session of the sign-in through the bot (#454), as
/// the records routes go (`RecordsClient`). Logs carry the route and the status only — never amounts, shops or cards
/// (#269).
struct StatementClient: Sendable {
    /// The largest file the server reads.
    static let fileLimit = 5 * 1024 * 1024
    /// Parsing a year of a card and matching it takes seconds; the PC behind Tailscale may be slow to wake.
    static let timeout: TimeInterval = 60

    private static let logger = Logger(subsystem: "kapelka", category: "statement")

    let configuration: @Sendable () -> RecordsAccess?
    let transport: any HTTPTransport
    var signedOut: @Sendable (_ session: String) async -> Void = { _ in }

    func parse(_ file: Data) async throws(StatementFailure) -> ParsedStatement {
        guard file.count <= Self.fileLimit else { throw .tooLarge }
        return try await call("parse", body: file, type: "application/octet-stream", answer: ParsedStatement.self)
    }

    /// A bank's receipt (#629): only its text, read on the phone, goes; the answer is operations as of a statement.
    func receipt(text: String, fileName: String?) async throws(StatementFailure) -> ParsedStatement {
        try await call("receipt", body: try json(ReceiptBody(text: text, fileName: fileName)), type: "application/json",
                       answer: ParsedStatement.self)
    }

    private struct ReceiptBody: Encodable {
        let text: String
        let fileName: String?
    }

    func review(operations: [StatementOperation], cards: [String: String]) async throws(StatementFailure) -> StatementReview {
        let body = ReviewBody(
            operations: operations,
            cards: cards.sorted { $0.key < $1.key }.map { ReviewBody.Card(cardLast4: $0.key, accountId: $0.value) }
        )
        return try await call("review", body: try json(body), type: "application/json", answer: StatementReview.self)
    }

    func commit(_ body: StatementCommitBody) async throws(StatementFailure) -> StatementCommitted {
        try await call("commit", body: try json(body), type: "application/json", answer: StatementCommitted.self)
    }

    private struct ReviewBody: Encodable {
        struct Card: Encodable {
            let cardLast4: String
            let accountId: String
        }

        let operations: [StatementOperation]
        let cards: [Card]
    }

    private func json(_ value: some Encodable) throws(StatementFailure) -> Data {
        do {
            return try JSONEncoder().encode(value)
        } catch {
            throw .refused
        }
    }

    private func call<Answer: Decodable>(
        _ route: String, body: Data, type: String, answer: Answer.Type
    ) async throws(StatementFailure) -> Answer {
        guard let configuration = configuration() else { throw .notConfigured }
        guard let session = configuration.session else { throw .signedOut }
        var request = URLRequest(url: configuration.baseURL.appending(path: "api/statements/\(route)"))
        request.httpMethod = "POST"
        request.timeoutInterval = Self.timeout
        request.setValue(type, forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.send(.session, value: session)
        request.httpBody = body
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await transport.data(for: request)
        } catch {
            Self.logger.info("Statement \(route, privacy: .public): no answer")
            throw .later(QueueWait.of(error))
        }
        guard let http = response as? HTTPURLResponse else { throw .later(.noAnswer) }
        Self.logger.info("Statement \(route, privacy: .public): HTTP \(http.statusCode, privacy: .public)")
        guard (200..<300).contains(http.statusCode) else {
            let failure = Self.failure(status: http.statusCode, body: data)
            if failure == .signedOut {
                await signedOut(session)
            }
            throw failure
        }
        guard let envelope = try? JSONDecoder().decode(Envelope<Answer>.self, from: data), envelope.success else {
            Self.logger.error("Statement \(route, privacy: .public): the answer is not readable")
            throw .later(.noAnswer)
        }
        return envelope.data
    }

    /// The server's answer other than 2xx. The error comes nested from a handler and flat from middleware
    /// (`docs/pastel/api.md`, «Ошибки»); both carry `code`, and `context` when there is one.
    static func failure(status: Int, body: Data) -> StatementFailure {
        let error = ErrorBody(body)
        switch status {
        case 401:
            return .signedOut
        case 403 where error.code == "ACCESS_NOT_ALLOWED":
            return .signedOut
        case 413:
            return .tooLarge
        case 400 where error.code == "STATEMENT_UNREADABLE":
            return .unreadable(reason: error.context.string("reason"))
        case 400 where error.code == "VALIDATION_ERROR" && isAccountField(error.context.string("field")):
            return .accountUnusable
        case 409:
            guard let reason = error.context.string("reason"), let externalId = error.context.string("externalId") else {
                return .refused
            }
            return .conflict(reason: reason, externalId: externalId)
        case 404:
            return error.code == "NOT_FOUND" && error.context.string("resource") == "account" ? .accountGone : .later(.noAnswer)
        case 429:
            return .later(.busy)
        case 408:
            return .later(.noAnswer)
        case 400..<500:
            return .refused
        default:
            return .later(.noAnswer)
        }
    }

    /// The fields the server names when an account cannot take the statement: a record's `accountId` (hidden) or
    /// `currency` (the account is not in сум), a move's `moves[i].fromAccountId` / `toAccountId`.
    private static func isAccountField(_ field: String?) -> Bool {
        guard let field else { return false }
        return field == "accountId" || field == "currency" || field.hasSuffix(".fromAccountId") || field.hasSuffix(".toAccountId")
    }

    /// `code` and `context` of either shape; empty when the body is neither.
    private struct ErrorBody {
        var code: String?
        var context: [String: JSONValue] = [:]

        init(_ body: Data) {
            guard case let .object(root)? = try? JSONDecoder().decode(JSONValue.self, from: body) else { return }
            if case let .object(nested)? = root["error"] {
                code = nested.string("code")
                if case let .object(context)? = nested["context"] { self.context = context }
            } else {
                code = root.string("code")
                if case let .object(context)? = root["context"] { self.context = context }
            }
        }
    }
}

private struct Envelope<Payload: Decodable>: Decodable {
    let success: Bool
    let data: Payload
}
