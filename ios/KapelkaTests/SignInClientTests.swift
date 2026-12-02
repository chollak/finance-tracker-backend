import Foundation
import Testing
@testable import Kapelka

/// The sign-in through the bot as the client calls it (#454): the routes, the cookies by hand and Keychain.
@Suite("Вход: клиент", .serialized)
final class SignInClientTests {
    private static let service = "kapelka.tests.sign-in-client"
    private static let base = "https://kapelka-pc.example-tailnet.ts.net"

    init() {
        SignInHarness(service: Self.service).clean()
    }

    deinit {
        SignInHarness(service: Self.service).clean()
    }

    private func harness(_ replies: [FakeTransport.Reply] = []) -> SignInHarness {
        SignInHarness(service: Self.service, replies: replies)
    }

    @Test("«Войти через Telegram»: POST /api/auth/web-login от имени приложения; секрет входа — в Keychain")
    func start() async throws {
        let harness = harness([SignInReply.started])
        let login = try await harness.client.start()

        #expect(login.link.absoluteString == SignInReply.link)
        #expect(login.expiresAt == ServerMoment.parse(SignInReply.expiresAt))
        let request = try #require(await harness.transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "\(Self.base)/api/auth/web-login")
        #expect(request.value(forHTTPHeaderField: "User-Agent")?.hasPrefix("Kapelka-iOS/") == true)
        #expect(request.value(forHTTPHeaderField: "Cookie") == nil)
        // Not the Shortcut token: the sign-in is the user's own
        #expect(request.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == nil)
        #expect(try harness.keychain.read(.login) == SignInReply.loginSecret)
    }

    @Test("503 — вход недоступен, 429 — слишком много; секрет не сохраняется")
    func startRefused() async throws {
        let unavailable = harness([SignInReply.unavailable])
        await #expect(throws: SignInFailure.unavailable) { try await unavailable.client.start() }
        let tooMany = harness([.http(429, body: ServerReply.rateLimited)])
        await #expect(throws: SignInFailure.tooMany) { try await tooMany.client.start() }
        let offline = harness([.failure(.notConnectedToInternet)])
        await #expect(throws: SignInFailure.later(.offline)) { try await offline.client.start() }
        #expect(try unavailable.keychain.read(.login) == nil)
    }

    @Test("без адреса сервера ничего не уходит")
    func noAddress() async throws {
        let harness = SignInHarness(service: Self.service, address: nil)
        await #expect(throws: SignInFailure.noAddress) { try await harness.client.start() }
        #expect(await harness.transport.requests.isEmpty)
    }

    @Test("как идёт вход: GET /api/auth/web-login с cookie входа; без входа — без запроса")
    func status() async throws {
        let harness = harness([SignInReply.started, SignInReply.status("confirmed")])
        #expect(try await harness.client.status() == .none)
        #expect(await harness.transport.requests.isEmpty)

        _ = try await harness.client.start()
        #expect(try await harness.client.status() == .confirmed)
        let request = try #require(await harness.transport.requests.last)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.absoluteString == "\(Self.base)/api/auth/web-login")
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_login=\(SignInReply.loginSecret)")
    }

    @Test("«Это не я» говорится один раз: секрет входа стирается вместе с ответом")
    func rejectedOnce() async throws {
        let harness = harness([SignInReply.started, SignInReply.status("rejected")])
        _ = try await harness.client.start()
        #expect(try await harness.client.status() == .rejected)
        #expect(try harness.keychain.read(.login) == nil)
        #expect(try await harness.client.status() == .none)
    }

    @Test("подтверждённый вход становится сессией: она в Keychain, секрет входа стёрт")
    func openSession() async throws {
        let harness = harness([SignInReply.started, SignInReply.opened])
        _ = try await harness.client.start()
        let user = try await harness.client.openSession()

        #expect(user == SessionUser(telegramId: "597843119", firstName: "Шукур", username: "shukur"))
        let request = try #require(await harness.transport.requests.last)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "\(Self.base)/api/auth/session")
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_login=\(SignInReply.loginSecret)")
        #expect(harness.client.session == SignInReply.sessionSecret)
        #expect(try harness.keychain.read(.login) == nil)
    }

    @Test("409 — вход не подтверждён или уже взят: сессии нет")
    func notConfirmed() async throws {
        let harness = harness([SignInReply.started, SignInReply.notConfirmed])
        _ = try await harness.client.start()
        await #expect(throws: SignInFailure.notConfirmed) { try await harness.client.openSession() }
        #expect(harness.client.session == nil)
    }

    @Test("401 на GET /api/auth/session — сессия кончилась, телефон её забывает")
    func sessionEnded() async throws {
        let harness = harness([SignInReply.signedOut])
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)

        await #expect(throws: SignInFailure.signedOut) { try await harness.client.user() }
        let request = try #require(await harness.transport.requests.first)
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(SignInReply.sessionSecret)")
        #expect(harness.client.session == nil)
    }

    @Test("без сети имя не читается, но сессия остаётся")
    func userOffline() async throws {
        let harness = harness([.failure(.notConnectedToInternet)])
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)

        await #expect(throws: SignInFailure.later(.offline)) { try await harness.client.user() }
        #expect(harness.client.session == SignInReply.sessionSecret)
    }

    @Test("«Выйти»: DELETE /api/auth/session, и Keychain пуст — даже без ответа сервера")
    func signOut() async throws {
        let answered = harness([SignInReply.signedOutBody])
        try answered.keychain.save(SignInReply.sessionSecret, as: .session)
        await answered.client.signOut()
        let request = try #require(await answered.transport.requests.first)
        #expect(request.httpMethod == "DELETE")
        #expect(request.url?.absoluteString == "\(Self.base)/api/auth/session")
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(SignInReply.sessionSecret)")
        #expect(answered.client.session == nil)

        let offline = harness([.failure(.notConnectedToInternet)])
        try offline.keychain.save(SignInReply.sessionSecret, as: .session)
        try offline.keychain.save(SignInReply.loginSecret, as: .login)
        await offline.client.signOut()
        #expect(offline.client.session == nil)
        #expect(try offline.keychain.read(.login) == nil)
    }

    @Test("«Отменить вход»: DELETE /api/auth/web-login, секрет входа стёрт и без ответа")
    func cancel() async throws {
        let harness = harness([SignInReply.started, .failure(.timedOut)])
        _ = try await harness.client.start()
        await harness.client.cancel()

        let request = try #require(await harness.transport.requests.last)
        #expect(request.httpMethod == "DELETE")
        #expect(request.url?.absoluteString == "\(Self.base)/api/auth/web-login")
        #expect(try harness.keychain.read(.login) == nil)
    }
}
