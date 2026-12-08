import Foundation
import os

/// Why «Сверить остаток» did not go through (#640). It works only with the server at hand — nothing waits in the queue:
/// the server counts the difference from its own balance, so an adjustment sent later would take in whatever changed
/// meanwhile, and `POST /api/moves` has no key that would make a repeat write nothing.
enum BalanceFailure: Error, Equatable, Sendable {
    case notConfigured
    /// No session, or the server ended it: sign in through the bot again (#454).
    case signedOut
    /// No answer to go by: no network, the PC asleep, 5xx, 429.
    case later(QueueWait)
    /// Records or edits of the phone still wait in the queue: the server's balance does not count them yet, and an
    /// adjustment now would count them twice once they go.
    case queueWaiting(Int)
    /// 404: the account is gone, or it is not the user's.
    case accountGone
    /// 400 «Account «…» is hidden»: the server adjusts visible accounts only.
    case accountHidden
    /// A record came into the queue while the adjustment went (#670) — an Apple Pay payment in the background: the
    /// server's balance did not count it, so it would count twice once sent. The adjustment was taken back.
    case recordArrived
    /// Any other 4xx: an amount the server does not take.
    case refused

    var message: String {
        switch self {
        case .notConfigured: "Укажите адрес сервера в настройках Kapelka"
        case .signedOut: "Нужно войти через Telegram — во вкладке «Записи»"
        case .later(.offline): "Нет связи с сервером. Остаток сверяется только при связи — попробуйте, когда она будет"
        case .later(.noAnswer): "Сервер не ответил — попробуйте ещё раз"
        case .later(.busy): "Сервер просит подождать — попробуйте через минуту"
        case .later(.serverError): "Сервер ответил ошибкой — попробуйте ещё раз"
        case let .queueWaiting(count): "Сначала уйдут записи из очереди (\(count)) — сверьте, когда они отправятся"
        case .accountGone: "Счёт удалён или скрыт"
        case .accountHidden: "Счёт скрыт — сверить остаток можно только у видимого счёта"
        case .recordArrived: "Пока сверяли, пришла новая запись — сверьте ещё раз"
        case .refused: "Сервер не принял остаток"
        }
    }
}

/// The adjustment the server wrote: its id, for «Вернуть», and the signed difference it counted.
struct BalanceAdjustment: Equatable, Sendable {
    let moveId: String
    /// The balance typed: what the account shows after it.
    let balanceMinor: Int
    /// What the server counted against its own balance; 0 — it already matched, nothing written.
    let differenceMinor: Int
    /// A record came into the queue while it went and taking it back did not go through (#670): it may count twice —
    /// «Вернуть» and check again.
    var needsRecheck = false
    /// When the server answered «already matches» — its `Date` header: a lost answer's adjustment is looked for around
    /// the server's clock, not the phone's (#686). `nil` when written, or without the header.
    var answeredAt: Date?

    var isWritten: Bool { !moveId.isEmpty }
}

/// What the app reads of a move `POST /api/moves` wrote (`AccountMove` of `docs/api/openapi.yaml`): its id for
/// «Вернуть» and the difference written.
struct SavedMove: Decodable, Equatable, Sendable {
    let id: String
    let toAmountMinor: Int
}

/// `POST /api/moves` with `kind: adjustment` and `DELETE /api/moves/:id` (`docs/pastel/api.md`, «Перемещения»), with
/// the session of the sign-in through the bot (#454), as the statement goes (`StatementClient`). Logs carry the route
/// and the status only — never an amount or an account (#269).
struct BalanceClient: Sendable {
    static let timeout: TimeInterval = 30
    /// The server's words when the balance typed is the one it counts: nothing is written (`CreateMoveUseCase`).
    static let alreadyMatches = "The balance already matches"
    /// The end of the server's words for a hidden account: «Account «Карта» is hidden».
    static let hidden = "is hidden"

    private static let logger = Logger(subsystem: "kapelka", category: "balance")

    let configuration: @Sendable () -> RecordsAccess?
    let transport: any HTTPTransport
    var signedOut: @Sendable (_ session: String) async -> Void = { _ in }

    /// Writes the difference between `balanceMinor` and the server's balance as an adjustment. The server's balance
    /// already being `balanceMinor` — a repeat after a lost answer among them — writes nothing and is no failure.
    func adjust(accountId: String, balanceMinor: Int) async throws(BalanceFailure) -> BalanceAdjustment {
        let encoded: Data
        do {
            encoded = try JSONEncoder().encode(AdjustBody(accountId: accountId, balanceMinor: balanceMinor))
        } catch {
            throw .refused
        }
        let (status, data, answeredAt) = try await call("POST", path: "api/moves", body: encoded)
        if status == 400, Self.message(data) == Self.alreadyMatches {
            return BalanceAdjustment(moveId: "", balanceMinor: balanceMinor, differenceMinor: 0, answeredAt: answeredAt)
        }
        if status == 400, Self.message(data)?.hasSuffix(Self.hidden) == true { throw .accountHidden }
        try await check(status, data)
        guard let envelope = try? JSONDecoder().decode(Envelope.self, from: data), envelope.success else {
            Self.logger.error("Balance adjust: the answer is not readable")
            throw .later(.noAnswer)
        }
        return BalanceAdjustment(
            moveId: envelope.data.id, balanceMinor: balanceMinor, differenceMinor: envelope.data.toAmountMinor
        )
    }

    /// «Вернуть»: the adjustment deleted softly, the balance as it was. A repeat changes nothing.
    func remove(moveId: String) async throws(BalanceFailure) {
        let (status, data, _) = try await call("DELETE", path: "api/moves/\(moveId)", body: nil)
        try await check(status, data)
    }

    private struct AdjustBody: Encodable {
        let kind = "adjustment"
        let accountId: String
        let balanceMinor: Int
    }

    private struct Envelope: Decodable {
        let success: Bool
        let data: SavedMove
    }

    /// The status, the body and the moment of the server's `Date` header.
    private func call(
        _ method: String, path: String, body: Data?
    ) async throws(BalanceFailure) -> (Int, Data, Date?) {
        guard let configuration = configuration() else { throw .notConfigured }
        guard let session = configuration.session else { throw .signedOut }
        var request = URLRequest(url: configuration.baseURL.appending(path: path))
        request.httpMethod = method
        request.timeoutInterval = Self.timeout
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        request.send(.session, value: session)
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await transport.data(for: request)
        } catch {
            Self.logger.info("Balance \(method, privacy: .public): no answer")
            throw .later(QueueWait.of(error))
        }
        guard let http = response as? HTTPURLResponse else { throw .later(.noAnswer) }
        Self.logger.info("Balance \(method, privacy: .public): HTTP \(http.statusCode, privacy: .public)")
        if Self.failure(status: http.statusCode, body: data) == .signedOut {
            await signedOut(session)
        }
        return (http.statusCode, data, http.value(forHTTPHeaderField: "Date").flatMap(Self.httpDate))
    }

    /// `Date: Sat, 05 Dec 2026 09:17:50 GMT` (RFC 9110); made once (`ios/UX.md`).
    private static let httpDateFormat = Date.ParseStrategy(
        format: """
            \(weekday: .abbreviated), \(day: .twoDigits) \(month: .abbreviated) \(year: .defaultDigits) \
            \(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)):\(minute: .twoDigits):\(second: .twoDigits) GMT
            """,
        locale: Locale(identifier: "en_US_POSIX"),
        timeZone: TimeZone(identifier: "GMT")!
    )

    static func httpDate(_ text: String) -> Date? {
        try? Date(text, strategy: httpDateFormat)
    }

    private func check(_ status: Int, _ data: Data) async throws(BalanceFailure) {
        guard !(200..<300).contains(status) else { return }
        throw Self.failure(status: status, body: data)
    }

    /// The server's answer other than 2xx, read as `StatementClient` reads it.
    static func failure(status: Int, body: Data) -> BalanceFailure {
        switch StatementClient.failure(status: status, body: body) {
        case .signedOut: .signedOut
        case let .later(wait): .later(wait)
        case .accountGone: .accountGone
        default: status == 404 ? .accountGone : (400..<500).contains(status) ? .refused : .later(.noAnswer)
        }
    }

    /// `error.message` of the server's answer, nested or flat.
    private static func message(_ body: Data) -> String? {
        guard case let .object(root)? = try? JSONDecoder().decode(JSONValue.self, from: body) else { return nil }
        if case let .object(nested)? = root["error"] { return nested.string("message") }
        return root.string("message")
    }
}
