import Foundation
import os

/// Why a call to the records routes did not do what was asked (FT-219, «ответы»).
enum RecordsFailure: Error, Equatable, Sendable {
    /// No server address yet: nothing was sent.
    case notConfigured
    /// No session on the phone, or the server ended it (401) or does not let the account in (403 `ACCESS_NOT_ALLOWED`):
    /// the user signs in through the bot again (#454). Another 403 — a record of another account — is `refused` (#467). The records routes go with the session, not the Shortcut token.
    case signedOut
    /// 404 `context.resource` `transaction` (before #359 «Transaction not found») on delete, restore or edit: deleted
    /// elsewhere — in the Mini App or the bot.
    case recordGone
    /// 404 `context.resource` `category` (before #359 «Category not found») on edit: the record lives, the list of
    /// categories is old.
    case categoryGone
    /// No answer to go by, for the reason the queue names (#282, `QueueWait`): no network or Tailscale off —
    /// `offline`; a timeout (the PC asleep), 5xx, 408, a 404 not about the record, an answer that is not Kapelka's (a
    /// proxy, a Wi-Fi login page) — `noAnswer`; 429 — `busy`. The list from the cache; an edit changes nothing.
    case later(QueueWait)
    /// 400 and the other 4xx: the server refused the request itself. Its text goes to the log (`RecordsClient`).
    case refused
    /// The copy on the phone or the queue cannot be opened yet — before the first unlock (#483).
    case copyUnavailable
    /// No copy on the phone yet and no reason known from its synchronisation: an edit has nothing to change (#483).
    case noCopy

    /// The short reason after «Не вернул «такси» —», in the words of the card on «Записать» (`LastPhrase`).
    var reason: String {
        switch self {
        case .notConfigured: "нет адреса сервера"
        case .signedOut: "нужно войти"
        case .recordGone: "запись уже удалена"
        case .categoryGone: "категории уже нет"
        case .later(.offline): "нет связи"
        case .later(.noAnswer): "сервер не ответил"
        case .later(.busy): "сервер просит подождать"
        case .later(.serverError): "сервер ответил ошибкой"
        case .refused: "сервер не принял запрос"
        case .copyUnavailable: "записи на телефоне пока закрыты"
        case .noCopy: "записи ещё не загрузились на телефон"
        }
    }

    /// The reason alone, as a sentence starts: the line over the list, the screen without a cache.
    var title: String {
        reason.prefix(1).uppercased() + reason.dropFirst()
    }

    /// What the bar and the sheet say.
    var message: String {
        switch self {
        case .notConfigured: "Укажите адрес сервера в настройках Kapelka"
        case .signedOut: "Войдите через Telegram во вкладке «Записи»"
        case .recordGone, .categoryGone, .refused: title
        case .copyUnavailable: "\(title) — разблокируйте телефон и попробуйте ещё раз"
        case .noCopy: "\(title) — откройте вкладку «Записи» и попробуйте ещё раз"
        case .later: "\(title) — попробуйте позже"
        }
    }
}

/// Where the records go: the queue's address and the session of the sign-in through the bot (#454).
struct RecordsAccess: Equatable, Sendable {
    let baseURL: URL
    /// `daftar_session` from Keychain (`SessionKeychain`); nil before the sign-in.
    let session: String?
    /// Whose the session is — the Telegram id (#467): the copy on disk is kept per account. nil — not known yet.
    let account: String?
}

/// The one records route the app still reads from the server itself: the accounts for «Карты → счета» of the settings
/// (#415), with the session of the sign-in through the bot (#454). «Записи» read the copy on the phone and edit through
/// the queue (#483); the failures here are also how the queue and the synchronisation read an answer.
struct RecordsClient: Sendable {
    /// A read on the tailnet answers in well under a second; the screen should not wait for a minute as the queue does.
    static let timeout: TimeInterval = 15

    private static let logger = Logger(subsystem: "kapelka", category: "records-client")

    let configuration: @Sendable () -> RecordsAccess?
    let transport: any HTTPTransport
    /// The server no longer takes the session the request went with (401, 403 `ACCESS_NOT_ALLOWED`): the app forgets
    /// it, if it is still the one on the phone (#467), and shows the sign-in.
    var signedOut: @Sendable (_ session: String) async -> Void = { _ in }

    /// All the user's accounts, hidden too.
    func accounts() async throws(RecordsFailure) -> [RecordAccount] {
        try await call(.accounts, answer: RecordAccounts.self).accounts
    }

    /// «Новая категория» (#711): added on the server at once — a record needs its id. Not through the queue: without a
    /// connection the user is told so and picks an existing one.
    func addCategory(_ category: NewCategory) async throws(RecordsFailure) -> CopyCategory {
        try await call(.addCategory(category), answer: AddedCategory.self).copy
    }

    /// «Категории» of the settings (#714): rename, hide or show, move into another or out to the top.
    func changeCategory(_ id: String, _ change: CategoryChange) async throws(RecordsFailure) -> CopyCategory {
        try await call(.changeCategory(id, change), answer: AddedCategory.self).copy
    }

    /// «Новый счёт» of «Настройки → Счета» (roadmap №6): on the server at once, then the copy follows.
    func addAccount(_ account: NewAccount) async throws(RecordsFailure) -> RecordAccount {
        try await call(.addAccount(account), answer: RecordAccount.self)
    }

    /// «Счета»: rename, hide or show.
    func changeAccount(_ id: String, _ change: AccountChange) async throws(RecordsFailure) -> RecordAccount {
        try await call(.changeAccount(id, change), answer: RecordAccount.self)
    }

    /// «Магазин → категория» (roadmap №4): the user's rules.
    func merchantRules() async throws(RecordsFailure) -> [MerchantRule] {
        try await call(.merchantRules, answer: [MerchantRule].self)
    }

    /// The merchant's rule, new or instead of the old one.
    func putMerchantRule(merchant: String, categoryId: String) async throws(RecordsFailure) -> MerchantRule {
        try await call(.putMerchantRule(merchant: merchant, categoryId: categoryId), answer: MerchantRule.self)
    }

    func deleteMerchantRule(_ merchantKey: String) async throws(RecordsFailure) {
        _ = try await call(.deleteMerchantRule(merchantKey), answer: DeletedRule.self)
    }

    /// «Цели» (roadmap №10).
    func savingsGoals() async throws(RecordsFailure) -> [SavingsGoal] {
        try await call(.savingsGoals, answer: [SavingsGoal].self)
    }

    func addSavingsGoal(_ fields: SavingsGoalFields) async throws(RecordsFailure) -> SavingsGoal {
        try await call(.addSavingsGoal(fields), answer: SavingsGoal.self)
    }

    func changeSavingsGoal(_ id: String, _ fields: SavingsGoalFields) async throws(RecordsFailure) -> SavingsGoal {
        try await call(.changeSavingsGoal(id, fields), answer: SavingsGoal.self)
    }

    func deleteSavingsGoal(_ id: String) async throws(RecordsFailure) {
        _ = try await call(.deleteSavingsGoal(id), answer: DeletedRule.self)
    }

    /// «Спросить Kapelka» (roadmap №9): the AI's answer from the server's totals.
    func ask(_ question: String) async throws(RecordsFailure) -> AskAnswer {
        try await call(.ask(question), answer: AskAnswer.self)
    }

    /// An action of the assistant (#896) — confirmed, chosen or undone: `POST /api/ask/apply` with it as it came.
    func applyAssistant(_ action: JSONValue) async throws(RecordsFailure) -> AskAnswer {
        try await call(.applyAssistant(action), answer: AskAnswer.self)
    }

    /// «План месяца» (roadmap №7): `PATCH /api/settings` with `monthPlanMinor`; `nil` takes the plan away.
    func setMonthPlan(_ minor: Int?) async throws(RecordsFailure) {
        _ = try await call(.monthPlan(minor), answer: SettingsAnswer.self)
    }

    private func call<Answer: Decodable>(
        _ route: Route,
        answer: Answer.Type
    ) async throws(RecordsFailure) -> Answer {
        guard let configuration = configuration() else { throw .notConfigured }
        guard let session = configuration.session else { throw .signedOut }
        let request = route.request(to: configuration.baseURL, session: session)
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await transport.data(for: request)
        } catch {
            Self.logger.info("Records \(route.name, privacy: .public): no answer, \(error.localizedDescription, privacy: .public)")
            // The queue's own reading of the error: «Записи» and the card on «Записать» say the same at the same minute
            throw .later(QueueWait.of(error))
        }
        guard let http = response as? HTTPURLResponse else { throw .later(.noAnswer) }
        Self.logger.info("Records \(route.name, privacy: .public): HTTP \(http.statusCode, privacy: .public)")
        guard (200..<300).contains(http.statusCode) else {
            let failure = Self.failure(status: http.statusCode, body: data, editsRecord: route.editsRecord)
            if failure == .refused {
                Self.logRefusal(route, status: http.statusCode, body: data)
            }
            if failure == .signedOut {
                await signedOut(session)
            }
            throw failure
        }
        guard let envelope = try? JSONDecoder().decode(Envelope<Answer>.self, from: data), envelope.success else {
            // Not Kapelka's answer: a login page or a proxy; or a contract the app does not know yet
            Self.logger.error("Records \(route.name, privacy: .public): the answer is not readable")
            throw .later(.noAnswer)
        }
        return envelope.data
    }

    /// A 4xx other than 401, 404, 408 and 429 is the server refusing the request — a 403 too, unless it is
    /// `ACCESS_NOT_ALLOWED`: the server answers 403 `AUTHORIZATION_ERROR` for a record of another account
    /// (`ErrorFactory.authorization`), and that ends no session (#467). 429 is «просит подождать», as for the queue (`CaptureClient.outcome`); anything else that is not
    /// the records' answer is «сервер не ответил».
    static func failure(status: Int, body: Data, editsRecord: Bool) -> RecordsFailure {
        switch status {
        case 401:
            return .signedOut
        case 403 where ServerError(body: body)?.code == "ACCESS_NOT_ALLOWED":
            return .signedOut
        case 404:
            // Only the record's own «not found»; a route the server lacks or a proxy's 404 says nothing about it
            guard editsRecord, let notFound = ServerError(body: body)?.notFound else { return .later(.noAnswer) }
            return notFound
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

    /// The route, the status and the server's code in the open; its text private — it may name a category or carry an
    /// id («Category «Кафе» is for expenses…»), and the device's log is not only the app's.
    private static func logRefusal(_ route: Route, status: Int, body: Data) {
        let server = ServerError(body: body)
        let code = server?.code ?? "no code"
        let text = server?.message ?? "no text"
        logger.notice("""
            Records \(route.name, privacy: .public): refused, HTTP \(status, privacy: .public) \
            \(code, privacy: .public): \(text, privacy: .private)
            """)
    }
}

private enum Route {
    case accounts
    case addCategory(NewCategory)
    case changeCategory(String, CategoryChange)
    case monthPlan(Int?)
    case addAccount(NewAccount)
    case changeAccount(String, AccountChange)
    case merchantRules
    case putMerchantRule(merchant: String, categoryId: String)
    case deleteMerchantRule(String)
    case savingsGoals
    case addSavingsGoal(SavingsGoalFields)
    case changeSavingsGoal(String, SavingsGoalFields)
    case deleteSavingsGoal(String)
    case ask(String)
    case applyAssistant(JSONValue)

    /// For the log: never ids, amounts or names.
    var name: String {
        switch self {
        case .accounts: "accounts"
        case .addCategory: "add category"
        case .changeCategory: "change category"
        case .monthPlan: "month plan"
        case .addAccount: "add account"
        case .changeAccount: "change account"
        case .merchantRules: "merchant rules"
        case .putMerchantRule: "put merchant rule"
        case .deleteMerchantRule: "delete merchant rule"
        case .savingsGoals: "savings goals"
        case .addSavingsGoal: "add savings goal"
        case .changeSavingsGoal: "change savings goal"
        case .deleteSavingsGoal: "delete savings goal"
        case .ask: "ask"
        case .applyAssistant: "apply assistant"
        }
    }

    /// The AI takes longer than a list to answer.
    var timeout: TimeInterval {
        if case .ask = self { return 40 }
        return RecordsClient.timeout
    }

    /// A 404 here is not about a record.
    var editsRecord: Bool { false }

    func request(to baseURL: URL, session: String) -> URLRequest {
        let api = baseURL.appending(path: "api")
        var request: URLRequest
        switch self {
        case .accounts:
            request = URLRequest(url: api.appending(path: "accounts"))
            request.httpMethod = "GET"
        case let .addCategory(category):
            request = URLRequest(url: api.appending(path: "categories"))
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONEncoder().encode(category)
        case let .changeCategory(id, change):
            request = URLRequest(url: api.appending(path: "categories").appending(path: id))
            request.httpMethod = "PATCH"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = change.body
        case let .monthPlan(minor):
            request = URLRequest(url: api.appending(path: "settings"))
            request.httpMethod = "PATCH"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = minor.map { Data(#"{"monthPlanMinor":\#($0)}"#.utf8) } ?? Data(#"{"monthPlanMinor":null}"#.utf8)
        case let .addAccount(account):
            request = URLRequest(url: api.appending(path: "accounts"))
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONEncoder().encode(account)
        case let .changeAccount(id, change):
            request = URLRequest(url: api.appending(path: "accounts").appending(path: id))
            request.httpMethod = "PATCH"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = change.body
        case .merchantRules:
            request = URLRequest(url: api.appending(path: "merchant-rules"))
            request.httpMethod = "GET"
        case let .putMerchantRule(merchant, categoryId):
            request = URLRequest(url: api.appending(path: "merchant-rules"))
            request.httpMethod = "PUT"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONSerialization.data(
                withJSONObject: ["merchant": merchant, "categoryId": categoryId], options: [.sortedKeys]
            )
        case let .deleteMerchantRule(key):
            request = URLRequest(url: api.appending(path: "merchant-rules").appending(path: key))
            request.httpMethod = "DELETE"
        case .savingsGoals:
            request = URLRequest(url: api.appending(path: "savings-goals"))
            request.httpMethod = "GET"
        case let .addSavingsGoal(fields):
            request = URLRequest(url: api.appending(path: "savings-goals"))
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = fields.body
        case let .changeSavingsGoal(id, fields):
            request = URLRequest(url: api.appending(path: "savings-goals").appending(path: id))
            request.httpMethod = "PATCH"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = fields.body
        case let .deleteSavingsGoal(id):
            request = URLRequest(url: api.appending(path: "savings-goals").appending(path: id))
            request.httpMethod = "DELETE"
        case let .ask(question):
            request = URLRequest(url: api.appending(path: "ask"))
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: ["question": question])
        case let .applyAssistant(action):
            request = URLRequest(url: api.appending(path: "ask").appending(path: "apply"))
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONEncoder().encode(["action": action])
        }
        request.timeoutInterval = timeout
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.send(.session, value: session)
        return request
    }
}

/// A `DELETE` answers with what went: only that it came back.
private struct DeletedRule: Decodable {}

/// The settings the PATCH answers with: only that they came back.
private struct SettingsAnswer: Decodable {}

private struct Envelope<Payload: Decodable>: Decodable {
    let success: Bool
    let data: Payload
}

private extension ServerError {
    /// `NotFoundError('Transaction', id)` or `NotFoundError('Category', id)` from `handleControllerError`; the
    /// `notFoundHandler`'s «Route … not found» is neither. Its `context.resource` decides (#359); a server before #359
    /// sends none, and then the start of the message does, as it did.
    var notFound: RecordsFailure? {
        guard code == "NOT_FOUND" else { return nil }
        if let resource {
            switch resource {
            case "transaction": return .recordGone
            case "category": return .categoryGone
            default: return nil
            }
        }
        if message.hasPrefix("Transaction not found") { return .recordGone }
        if message.hasPrefix("Category not found") { return .categoryGone }
        return nil
    }
}
