import Foundation
import os

/// Who is signed in: the answer of `POST` and `GET /api/auth/session` (`docs/pastel/api.md`, FT-128).
struct SessionUser: Decodable, Equatable, Sendable {
    let telegramId: String
    let firstName: String?
    let username: String?

    /// «Шукур», else «@shukur», else the Telegram id: what «Аккаунт» in the settings names.
    var name: String {
        if let firstName, !firstName.isEmpty { return firstName }
        if let username, !username.isEmpty { return "@\(username)" }
        return "Telegram \(telegramId)"
    }
}

/// The login under way: the bot link and the end of its 5 minutes.
struct PendingLogin: Equatable, Sendable {
    let link: URL
    let expiresAt: Date
}

/// How the login of this phone went: `GET /api/auth/web-login`.
enum LoginStatus: Equatable, Sendable {
    case pending(PendingLogin)
    /// «Подтвердить» in the bot: time to take the session.
    case confirmed
    /// «Это не я» — said once: the server forgets the login with this answer.
    case rejected
    /// The 5 minutes are over.
    case expired
    /// No login: none started, cancelled, already a session.
    case none
}

/// Why the sign-in did not do what was asked.
enum SignInFailure: Error, Equatable, Sendable {
    /// No server address in the settings: nothing was sent.
    case noAddress
    /// 503 `LOGIN_UNAVAILABLE`: the server does not know its bot.
    case unavailable
    /// 429: 10 links an address per 15 minutes.
    case tooMany
    /// 409 `LOGIN_NOT_CONFIRMED`: not confirmed, taken already, or the 5 minutes to take it are over.
    case notConfirmed
    /// 403: the Telegram account is not let in (`ALLOWED_TELEGRAM_IDS`).
    case notAllowed
    /// 401, or no session on the phone: the user has to sign in.
    case signedOut
    /// No answer to go by, for the queue's reasons (`QueueWait`).
    case later(QueueWait)
    /// Another 4xx: the server refused the request itself.
    case refused
    /// Keychain did not keep the secret: nothing to sign in with later.
    case keychain
}

/// The sign-in through the bot as the browser does it (FT-128, #454): `/api/auth/web-login` — the login this phone
/// waits for, `/api/auth/session` — its session. The two secrets come in `Set-Cookie`, live in Keychain
/// (`SessionKeychain`) and go back in a `Cookie` header; they are never logged.
struct SignInClient: Sendable {
    static let timeout: TimeInterval = 15
    /// The bot names the app by it: «Приложение Kapelka · iPhone» (`deviceLabel`, `webLogin.ts`).
    static let userAgent = "Kapelka-iOS/\(AppBuild.current().version) (iPhone)"

    private static let logger = Logger(subsystem: "kapelka", category: "sign-in")

    let address: @Sendable () -> URL?
    let transport: any HTTPTransport
    let keychain: SessionKeychain
    /// What «Выйти» takes besides Keychain: the copy of the user's data and the session's operations in the queue
    /// (#481). A session the server ended takes neither: the copy is the point of working without a connection, and no
    /// other account's sums can come into it — a sign-in of another account erases it (`signedIn`). The queue's phrases
    /// and the token stay.
    var forgotten: @Sendable () async -> Void = {}
    /// Who signed in, once the server named them: the copy of another account goes before anything of the new one
    /// (#481).
    var signedIn: @Sendable (_ telegramId: String) async -> Void = { _ in }

    /// The session's secret, for the requests of the screens; nil before the sign-in and after it ended.
    var session: String? {
        try? keychain.read(.session)
    }

    /// Whose the session is — the Telegram id (#467); nil before the sign-in, and for a session opened before #467
    /// until `user()` reads it.
    var account: String? {
        try? keychain.readAccount()
    }

    /// «Войти через Telegram»: a new link; the login's secret goes to Keychain.
    func start() async throws(SignInFailure) -> PendingLogin {
        let (data, response) = try await call("POST", "api/auth/web-login", userAgent: true)
        guard let secret = SessionCookie.login.value(in: response) else { throw .later(.noAnswer) }
        guard case let .pending(login) = try Self.status(of: data) else { throw .later(.noAnswer) }
        do {
            try keychain.save(secret, as: .login)
        } catch {
            throw .keychain
        }
        return login
    }

    /// How the waiting login went; `.none` without a request when the phone waits for none. «Это не я» is said once,
    /// so its secret goes with it, as the browser's cookie does.
    func status() async throws(SignInFailure) -> LoginStatus {
        guard let secret = try? keychain.read(.login) else { return .none }
        let (data, _) = try await call("GET", "api/auth/web-login", cookie: (.login, secret))
        let status = try Self.status(of: data)
        if status == .rejected || status == .none {
            try? keychain.delete(.login)
        }
        return status
    }

    /// «Отменить вход». The phone forgets the login whatever the server answers: its link runs out in 5 minutes anyway.
    func cancel() async {
        if let secret = try? keychain.read(.login) {
            _ = try? await call("DELETE", "api/auth/web-login", cookie: (.login, secret))
        }
        try? keychain.delete(.login)
    }

    /// The confirmed login becomes this phone's session.
    func openSession() async throws(SignInFailure) -> SessionUser {
        guard let secret = try? keychain.read(.login) else { throw .notConfirmed }
        let (data, response) = try await call("POST", "api/auth/session", cookie: (.login, secret))
        guard let session = SessionCookie.session.value(in: response) else { throw .later(.noAnswer) }
        let user = try Self.user(of: data)
        do {
            try keychain.save(session, as: .session)
        } catch {
            throw .keychain
        }
        // Without it «Записи» work, only their copy is not kept
        try? keychain.saveAccount(user.telegramId)
        try? keychain.delete(.login)
        await signedIn(user.telegramId)
        return user
    }

    /// Who is signed in. A session the server no longer takes is forgotten here: the 30 days ran out, or «Выйти» in
    /// another place closed it.
    func user() async throws(SignInFailure) -> SessionUser {
        guard let session else { throw .signedOut }
        let user: SessionUser
        do {
            let (data, _) = try await call("GET", "api/auth/session", cookie: (.session, session))
            user = try Self.user(of: data)
        } catch .signedOut {
            forget(ifStill: session)
            throw .signedOut
        }
        // A session opened before #467 learns whose it is — if it is still the one on the phone
        if account == nil, self.session == session {
            try? keychain.saveAccount(user.telegramId)
            await signedIn(user.telegramId)
        }
        return user
    }

    /// «Выйти»: the phone forgets the session first, then the server closes it with the secret read before — an app
    /// killed while the request waits up to 15 s leaves no secret behind (#467). Without it on the phone nobody can
    /// use the session the server may still keep until its 30 days end.
    func signOut() async {
        await close(await leave())
    }

    /// The first half of «Выйти»: the phone forgets the session, then the copy and the session's operations go (#481);
    /// its secret, read before, is for `close`.
    func leave() async -> String? {
        let session = session
        forget()
        await forgotten()
        return session
    }

    /// The second half of «Выйти»: the server closes the session the phone has left.
    func close(_ session: String?) async {
        guard let session else { return }
        do {
            _ = try await call("DELETE", "api/auth/session", cookie: (.session, session))
        } catch {
            Self.logger.info("Sign-out not confirmed by the server: \(String(describing: error), privacy: .public)")
        }
    }

    /// «Удалить мои данные» (#786): `DELETE /api/me/data` with the session — the server deletes everything it keeps of
    /// the person (#773). Only the request: the phone signs out after the server said yes (`AuthSession.deleteMyData`),
    /// so a refusal or no network erases nothing here. A session the server no longer takes is forgotten, as in `user`.
    func deleteMyData() async throws(SignInFailure) {
        guard let session else { throw .signedOut }
        do {
            _ = try await call("DELETE", "api/me/data", cookie: (.session, session))
        } catch .signedOut {
            forget(ifStill: session)
            throw .signedOut
        }
    }

    /// The server no longer takes the session a request went with (#467). Forgotten only if it is still the one on the
    /// phone: an answer to a request of the session before a new sign-in must not end the new one. `true` — it was. The
    /// copy and the session's operations stay: they wait for the sign-in (#481).
    @discardableResult
    func forget(ifStill sent: String) -> Bool {
        guard session == sent else { return false }
        forget()
        return true
    }

    /// Nothing of the sign-in stays in Keychain. The copy stays: only «Выйти» (`leave`) and another account take it
    /// (#481; until then a session the server ended erased it — #465, #473).
    func forget() {
        do {
            try keychain.deleteAll()
        } catch {
            Self.logger.error("Keychain kept the session: \(String(describing: error), privacy: .public)")
        }
    }

    private func call(
        _ method: String,
        _ path: String,
        cookie: (SessionCookie, String)? = nil,
        userAgent: Bool = false
    ) async throws(SignInFailure) -> (Data, HTTPURLResponse) {
        guard let base = address() else { throw .noAddress }
        var request = URLRequest(url: base.appending(path: path))
        request.httpMethod = method
        request.timeoutInterval = Self.timeout
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if userAgent {
            request.setValue(Self.userAgent, forHTTPHeaderField: "User-Agent")
        }
        if let cookie {
            request.send(cookie.0, value: cookie.1)
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await transport.data(for: request)
        } catch {
            throw .later(QueueWait.of(error))
        }
        guard let http = response as? HTTPURLResponse else { throw .later(.noAnswer) }
        if let failure = Self.failure(status: http.statusCode, body: data) {
            Self.logger.info("Sign-in \(method, privacy: .public) \(path, privacy: .public): \(http.statusCode)")
            throw failure
        }
        return (data, http)
    }

    private static func failure(status: Int, body: Data) -> SignInFailure? {
        switch status {
        case 200..<300: nil
        case 401: .signedOut
        case 403: .notAllowed
        case 409: .notConfirmed
        case 429: .tooMany
        case 503 where ServerError(body: body)?.code == "LOGIN_UNAVAILABLE": .unavailable
        // A 404 is not Kapelka's sign-in (a proxy, an old server); 408 and 5xx — no answer to go by
        case 404, 408, 500...: .later(.noAnswer)
        default: .refused
        }
    }

    private static func status(of data: Data) throws(SignInFailure) -> LoginStatus {
        guard let body = try? JSONDecoder().decode(Envelope<StatusBody>.self, from: data).data else {
            throw .later(.noAnswer)
        }
        switch body.status {
        case "pending":
            guard let link = body.link.flatMap(URL.init(string:)),
                  let expiresAt = body.expiresAt.flatMap(ServerMoment.parse) else { throw .later(.noAnswer) }
            return .pending(PendingLogin(link: link, expiresAt: expiresAt))
        case "confirmed": return .confirmed
        case "rejected": return .rejected
        case "expired": return .expired
        default: return .none
        }
    }

    private static func user(of data: Data) throws(SignInFailure) -> SessionUser {
        guard let body = try? JSONDecoder().decode(Envelope<UserBody>.self, from: data).data else {
            throw .later(.noAnswer)
        }
        return body.user
    }
}

private struct Envelope<Body: Decodable>: Decodable {
    let data: Body
}

private struct StatusBody: Decodable {
    let status: String
    let link: String?
    let expiresAt: String?
}

private struct UserBody: Decodable {
    let user: SessionUser
}

/// The server's ISO moments, with or without the milliseconds.
enum ServerMoment {
    static func parse(_ text: String) -> Date? {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return withFraction.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }
}
