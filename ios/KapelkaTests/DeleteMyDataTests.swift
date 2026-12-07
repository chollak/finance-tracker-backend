import Foundation
import Testing
@testable import Kapelka

/// «Удалить мои данные» in the settings (#786): the server deletes first (`DELETE /api/me/data`, #773); only its yes
/// signs the phone out and erases the copy. A refusal or no network changes nothing on the phone.
@MainActor
@Suite("Удалить мои данные (#786)", .serialized)
final class DeleteMyDataTests {
    private nonisolated static let service = "kapelka.tests.delete-my-data"

    init() {
        SignInHarness(service: Self.service).clean()
    }

    deinit {
        SignInHarness(service: Self.service).clean()
    }

    private static let deleted: FakeTransport.Reply = .http(
        200,
        body: #"{"success":true,"data":{"deletedRows":42},"timestamp":"2026-12-07T12:00:00.000Z"}"#
    )

    @Test("да сервера: DELETE /api/me/data с сессией, потом выход — Keychain пуст, копия стёрта, экраны забыли")
    func deletesThenSignsOut() async throws {
        let forgotten = ForgetCalls()
        let harness = SignInHarness(
            service: Self.service,
            replies: [Self.deleted, SignInReply.signedOutBody],
            forgotten: { await forgotten.add() }
        )
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)
        let session = AuthSession(client: harness.client)

        try await session.deleteMyData()

        let first = try #require(await harness.transport.requests.first)
        #expect(first.httpMethod == "DELETE")
        #expect(first.url?.path() == "/api/me/data")
        #expect(first.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(SignInReply.sessionSecret)")
        #expect(!session.isSignedIn)
        #expect(!session.endedByServer)
        #expect(session.user == nil)
        #expect(harness.client.session == nil)
        #expect(await forgotten.value == 1)
    }

    @Test("ошибка сервера — на телефоне ничего не стёрто")
    func refusedKeepsEverything() async throws {
        let forgotten = ForgetCalls()
        let harness = SignInHarness(
            service: Self.service,
            replies: [.http(500, body: #"{"success":false,"error":{"code":"STORAGE_ERROR","message":"x"}}"#)],
            forgotten: { await forgotten.add() }
        )
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)
        let session = AuthSession(client: harness.client)

        await #expect(throws: SignInFailure.later(.noAnswer)) { try await session.deleteMyData() }
        #expect(session.isSignedIn)
        #expect(harness.client.session == SignInReply.sessionSecret)
        #expect(await forgotten.value == 0)
        #expect(await harness.transport.requests.count == 1)
    }

    @Test("без сети — ничего не стёрто, текст про связь")
    func offlineKeepsEverything() async throws {
        let forgotten = ForgetCalls()
        let harness = SignInHarness(
            service: Self.service,
            replies: [.failure(.notConnectedToInternet)],
            forgotten: { await forgotten.add() }
        )
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)
        let session = AuthSession(client: harness.client)

        await #expect(throws: SignInFailure.later(.offline)) { try await session.deleteMyData() }
        #expect(session.isSignedIn)
        #expect(harness.client.session == SignInReply.sessionSecret)
        #expect(await forgotten.value == 0)
        #expect(DeleteMyDataDialog.failure(.later(.offline)).detail.contains("Нет связи"))
    }

    @Test("401 — вход закончился, как на любом экране; копия остаётся (#481)")
    func signedOutEndsSession() async throws {
        let forgotten = ForgetCalls()
        let harness = SignInHarness(
            service: Self.service,
            replies: [SignInReply.signedOut],
            forgotten: { await forgotten.add() }
        )
        try harness.keychain.save(SignInReply.sessionSecret, as: .session)
        let session = AuthSession(client: harness.client)

        await #expect(throws: SignInFailure.signedOut) { try await session.deleteMyData() }
        #expect(!session.isSignedIn)
        #expect(session.endedByServer)
        #expect(harness.client.session == nil)
        #expect(await forgotten.value == 0)
    }

    @Test("слова: как в Mini App, «Удалить всё» и «Оставить»; ошибка говорит, что ничего не изменилось")
    func words() {
        #expect(DeleteMyDataDialog.button == "Удалить мои данные")
        #expect(DeleteMyDataDialog.title == "Удалить все данные?")
        #expect(DeleteMyDataDialog.message.contains("навсегда"))
        #expect(DeleteMyDataDialog.confirm == "Удалить всё")
        #expect(DeleteMyDataDialog.dismiss == "Оставить")
        for failure in [SignInFailure.later(.noAnswer), .later(.offline), .tooMany, .noAddress] {
            let text = DeleteMyDataDialog.failure(failure)
            #expect(text.title == "Не получилось удалить данные")
            #expect(text.detail.contains("Ничего не изменилось"))
        }
    }
}

/// How many times something was called.
private actor ForgetCalls {
    private(set) var value = 0

    func add() {
        value += 1
    }
}
