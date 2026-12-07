import Foundation
import Testing
@testable import Kapelka

/// The sign-in screen's steps (#454): start, wait, the bot's answer, the session — and a session that ended.
@MainActor
@Suite("Вход: экран", .serialized)
final class SignInFlowTests {
    private nonisolated static let service = "kapelka.tests.sign-in-flow"
    private nonisolated static let tokenService = "kapelka.tests.sign-in-flow-token"

    /// The links the screen opened in Telegram.
    private var opened: [URL] = []

    init() {
        SignInHarness(service: Self.service).clean()
    }

    deinit {
        SignInHarness(service: Self.service).clean()
    }

    private func make(
        _ replies: [FakeTransport.Reply],
        pause: @escaping @Sendable (Duration) async throws -> Void = { _ in }
    ) -> (SignInHarness, AuthSession, SignInFlow) {
        let harness = SignInHarness(service: Self.service, replies: replies)
        let session = AuthSession(client: harness.client)
        let flow = SignInFlow(client: harness.client, session: session, open: { [weak self] url in
            self?.opened.append(url)
            return true
        }, pause: pause)
        return (harness, session, flow)
    }

    @Test("без входа — начальный экран; «Войти через Telegram» открывает чат с ботом и ждёт")
    func startAndWait() async throws {
        let (_, session, flow) = make([SignInReply.started])
        #expect(!session.isSignedIn)
        await flow.appeared()
        #expect(flow.screen == .start)

        await flow.start()
        guard case let .waiting(login) = flow.screen else {
            Issue.record("not waiting: \(flow.screen)")
            return
        }
        #expect(login.link.absoluteString == SignInReply.link)
        #expect(opened.map(\.absoluteString) == [SignInReply.link])
        #expect(!flow.busy)
    }

    @Test("«Подтвердить» в боте — сессия берётся, приложение входит")
    func confirmed() async throws {
        let (_, session, flow) = make([SignInReply.started, SignInReply.status("confirmed"), SignInReply.opened])
        await flow.appeared()
        await flow.start()
        await flow.check()

        #expect(session.isSignedIn)
        #expect(session.user?.name == "Шукур")
        #expect(session.client.session == SignInReply.sessionSecret)
    }

    @Test("ждёт по таймеру, пока бот не ответит")
    func polls() async throws {
        let (harness, session, flow) = make([
            SignInReply.started,
            .http(200, body: SignInReply.pendingBody),
            SignInReply.status("confirmed"),
            SignInReply.opened,
        ])
        await flow.appeared()
        await flow.start()
        await flow.keepAsking()

        #expect(session.isSignedIn)
        #expect(await harness.transport.requests.count == 4)
    }

    @Test("подтверждение поймал таймер: экран ушёл с ожидания и отменил опрос — сессия всё равно берётся")
    func confirmedByTimerSurvivesTheScreen() async throws {
        let gate = Gate()
        let (_, session, flow) = make([
            SignInReply.started,
            SignInReply.status("confirmed"),
            .held(gate, SignInReply.opened),
        ])
        await flow.appeared()
        await flow.start()

        // The screen's `.task(id: screen)`: SwiftUI cancels it as `screen` leaves «waiting»
        let polling = Task { await flow.keepAsking() }
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(5))
        while flow.screen != .signingIn, clock.now < deadline {
            await Task.yield()
        }
        #expect(flow.screen == .signingIn)
        polling.cancel()
        gate.open()
        await polling.value
        while !session.isSignedIn, clock.now < deadline {
            await Task.yield()
        }

        #expect(session.isSignedIn)
        #expect(session.client.session == SignInReply.sessionSecret)
    }

    @Test("«Это не я» — снова начало и почему")
    func rejected() async throws {
        let (_, session, flow) = make([SignInReply.started, SignInReply.status("rejected")])
        await flow.appeared()
        await flow.start()
        await flow.check()

        #expect(flow.screen == .start)
        #expect(flow.notice == .rejected)
        #expect(!session.isSignedIn)
    }

    @Test("5 минут прошли — «Вход не подтвердили»")
    func expired() async throws {
        let (_, _, flow) = make([SignInReply.started, SignInReply.status("expired")])
        await flow.appeared()
        await flow.start()
        await flow.check()
        #expect(flow.screen == .expired)
    }

    @Test("без сети экран ждёт дальше; не дошедшее взятие сессии возвращает к ожиданию")
    func offline() async throws {
        let (_, session, flow) = make([
            SignInReply.started,
            .failure(.notConnectedToInternet),
            SignInReply.status("confirmed"),
            .failure(.timedOut),
            SignInReply.status("confirmed"),
            SignInReply.opened,
        ])
        await flow.appeared()
        await flow.start()
        let waiting = flow.screen

        await flow.check()
        #expect(flow.screen == waiting)
        await flow.check()
        #expect(flow.screen == waiting)
        #expect(!session.isSignedIn)
        await flow.check()
        #expect(session.isSignedIn)
    }

    @Test("приложение закрыли, пока был в Telegram, — при открытии вход продолжается")
    func resumes() async throws {
        let (harness, session, flow) = make([SignInReply.status("confirmed"), SignInReply.opened])
        try harness.keychain.save(SignInReply.loginSecret, as: .login)

        await flow.appeared()
        #expect(session.isSignedIn)
    }

    @Test("«Отменить вход» — начало, секрет входа стёрт")
    func cancel() async throws {
        let (harness, _, flow) = make([SignInReply.started, SignInReply.status("none")])
        await flow.appeared()
        await flow.start()
        await flow.cancel()
        #expect(flow.screen == .start)
        #expect(try harness.keychain.read(.login) == nil)
    }

    @Test("сервер не начал вход — экран говорит почему")
    func startFailed() async throws {
        let (_, _, flow) = make([SignInReply.unavailable])
        await flow.appeared()
        await flow.start()
        #expect(flow.screen == .start)
        #expect(flow.notice == .unavailable)
        #expect(opened.isEmpty)
    }

    @Test("401 — сессия кончилась: экран входа говорит почему; очередь, токен и копия остаются (#481)")
    func sessionEnded() async throws {
        let folder = try TestFolders.make()
        let queue = CaptureFileStore(fileURL: folder.appending(path: "captures.json"))
        // What «Выйти» erases (`forgotten`): the copy on the phone
        let copy = folder.appending(path: "store.sqlite")
        let token = KeychainTokenStore(service: Self.tokenService)
        var waiting = QueueState()
        waiting.captures = [Capture(clientId: UUID(), text: "кофе 25к", capturedAt: Date(), timeZoneIdentifier: "Asia/Tashkent")]
        try queue.save(waiting)
        try Data("{}".utf8).write(to: copy)
        try token.save(TestSettings.token)
        defer { try? token.delete() }

        let harness = SignInHarness(service: Self.service, replies: [SignInReply.signedOut], forgotten: {
            try? FileManager.default.removeItem(at: copy)
        })
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)
        let changed = Calls()
        let session = AuthSession(client: harness.client, sessionChanged: { changed.add() })
        #expect(session.isSignedIn)

        await session.loadUser()
        #expect(!session.isSignedIn)
        #expect(session.endedByServer)
        #expect(harness.client.session == nil)
        // «Записи» keep the copy on screen: the same account's, read without a session (#499)
        #expect(changed.value == 0)
        let flow = SignInFlow(client: harness.client, session: session, open: { _ in true })
        #expect(flow.notice == .ended)

        #expect(try queue.load().captures.map(\.text) == ["кофе 25к"])
        #expect(try token.read() == TestSettings.token)
        // Only «Выйти» and another account take the copy now (#481; before it the server's 401 did — #465)
        #expect(FileManager.default.fileExists(atPath: copy.path()))
    }

    @Test("конец прежней сессии после нового входа — приложение остаётся в новой (#467)")
    func staleEndKeepsNewSession() async throws {
        let harness = SignInHarness(service: Self.service)
        try harness.keychain.save(SignInReply.newerSessionSecret, as: .session)
        let changed = Calls()
        let session = AuthSession(client: harness.client, sessionChanged: { changed.add() })

        session.ended()
        #expect(session.isSignedIn)
        #expect(!session.endedByServer)
        #expect(changed.value == 0)
    }

    @Test("«Выйти» — Keychain пуст, экран входа без «вход закончился», «Записи» прошлого входа забыты")
    func signOut() async throws {
        let harness = SignInHarness(service: Self.service, replies: [SignInReply.signedOutBody])
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)
        let changed = Calls()
        let session = AuthSession(client: harness.client, sessionChanged: { changed.add() })

        await session.signOut()
        #expect(!session.isSignedIn)
        #expect(!session.endedByServer)
        #expect(harness.client.session == nil)
        #expect(changed.value == 1)
    }

    @Test("«Выйти» — «Записи» забывают прошлый вход, когда сессии в Keychain уже нет (#475)")
    func signOutForgetsTheListAfterTheSession() async throws {
        let harness = SignInHarness(service: Self.service, replies: [SignInReply.signedOutBody])
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)
        let client = harness.client
        let sessionWhenChanged = Seen<String?>()
        let session = AuthSession(client: client, sessionChanged: { sessionWhenChanged.add(client.session) })

        await session.signOut()
        // A refresh started after the screens forgot the list finds no session to go with
        #expect(sessionWhenChanged.values == [nil])
        // The server still closes the session the phone left (#478): without its cookie it would keep it for 30 days
        let request = try #require(await harness.transport.requests.first)
        #expect(request.httpMethod == "DELETE")
        #expect(request.url?.path() == "/api/auth/session")
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(SignInReply.sessionSecret)")
    }

    @Test("вход, открытый до #467, узнаёт аккаунт при старте приложения (#475)")
    func learnsAccountAtStart() async throws {
        let harness = SignInHarness(service: Self.service, replies: [.http(200, body: SignInReply.userBody)])
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)
        let session = AuthSession(client: harness.client)
        #expect(harness.client.account == nil)

        await session.learnAccount()
        #expect(harness.client.account == "597843119")
        #expect(session.user?.name == "Шукур")
        let request = try #require(await harness.transport.requests.first)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path() == "/api/auth/session")
    }

    @Test("аккаунт известен или входа нет — при старте запроса нет (#475)")
    func learnsAccountOnlyWhenUnknown() async throws {
        let known = SignInHarness(service: Self.service)
        try known.keychain.save(SignInReply.sessionSecret, as: .session)
        try known.keychain.saveAccount("597843119")
        await AuthSession(client: known.client).learnAccount()
        #expect(await known.transport.requests.isEmpty)

        known.clean()
        let signedOut = SignInHarness(service: Self.service)
        await AuthSession(client: signedOut.client).learnAccount()
        #expect(await signedOut.transport.requests.isEmpty)
    }

    @Test("известный аккаунт не читается из Keychain при каждом приходе приложения (#659)")
    func knownAccountReadOnce() async throws {
        let harness = SignInHarness(service: Self.service)
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)
        try harness.keychain.saveAccount("597843119")
        let session = AuthSession(client: harness.client)
        await session.learnAccount()

        // Gone behind the app's back: had it been read again, the server would be asked whose the session is
        try harness.keychain.deleteAll()
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)
        await session.learnAccount()

        #expect(await harness.transport.requests.isEmpty)
    }

    @Test("вошёл — на экране ничего от прошлого входа (#467)")
    func signInForgetsTheListBefore() {
        let harness = SignInHarness(service: Self.service)
        let changed = Calls()
        let session = AuthSession(client: harness.client, sessionChanged: { changed.add() })

        session.signedIn(SessionUser(telegramId: "131184740", firstName: nil, username: nil))
        #expect(changed.value == 1)
    }
}

/// How many times the screens were told to forget the list of the session before.
@MainActor
private final class Calls {
    private(set) var value = 0

    func add() {
        value += 1
    }
}

/// What a callback saw, in the order it was called.
@MainActor
private final class Seen<Value> {
    private(set) var values: [Value] = []

    func add(_ value: Value) {
        values.append(value)
    }
}
