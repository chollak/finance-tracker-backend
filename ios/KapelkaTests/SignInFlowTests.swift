import Foundation
import Testing
@testable import Kapelka

/// The sign-in screen's steps (#454): start, wait, the bot's answer, the session — and a session that ended.
@MainActor
@Suite("Вход: экран", .serialized)
final class SignInFlowTests {
    private nonisolated static let service = "kapelka.tests.sign-in-flow"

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

    @Test("401 — сессия кончилась: экран входа говорит почему, очередь не тронута")
    func sessionEnded() async throws {
        let harness = SignInHarness(service: Self.service, replies: [SignInReply.signedOut])
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)
        let session = AuthSession(client: harness.client)
        #expect(session.isSignedIn)

        await session.loadUser()
        #expect(!session.isSignedIn)
        #expect(session.endedByServer)
        #expect(harness.client.session == nil)
        let flow = SignInFlow(client: harness.client, session: session, open: { _ in true })
        #expect(flow.notice == .ended)
    }

    @Test("«Выйти» — Keychain пуст, экран входа без «вход закончился»")
    func signOut() async throws {
        let harness = SignInHarness(service: Self.service, replies: [SignInReply.signedOutBody])
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)
        let session = AuthSession(client: harness.client)

        await session.signOut()
        #expect(!session.isSignedIn)
        #expect(!session.endedByServer)
        #expect(harness.client.session == nil)
    }
}
