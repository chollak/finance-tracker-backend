import Foundation
import Testing
@testable import Kapelka

/// Whose the copy is (#481, `ios-offline-sync.md`, раздел 1): «Выйти» and another account erase it with the session's
/// operations; phrases stay; a session the server ended keeps both.
@Suite("Копия по пользователю: «Выйти», другой аккаунт, сессия кончилась (#481)")
struct CopyAccountTests {
    /// The copy with a waiting edit and a waiting phrase.
    private static func withWaiting() async throws -> OfflineHarness {
        let harness = try OfflineHarness()
        try await harness.seeded()
        try await harness.copy.edit("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
        _ = try await harness.queue.add("такси 18к")
        return harness
    }

    @Test("«Выйти» — копии и операций сессии нет, фраза остаётся")
    func signOut() async throws {
        let harness = try await Self.withWaiting()

        await harness.copy.signedOut()

        #expect(try await harness.store.meta() == CopyMeta())
        #expect(try await harness.store.records().isEmpty)
        let state = await harness.queue.state()
        #expect(state.operations.isEmpty)
        #expect(state.captures.map(\.text) == ["такси 18к"])
    }

    @Test("вход другим пользователем — копия и операции прежнего стёрты, фраза остаётся")
    func otherAccount() async throws {
        let harness = try await Self.withWaiting()

        await harness.copy.signedIn(as: CopyFixtures.otherOwner)

        #expect(try await harness.store.meta() == CopyMeta())
        #expect(await harness.queue.state().operations.isEmpty)
        #expect(await harness.queue.state().captures.count == 1)
    }

    @Test("вход тем же пользователем — копия и операции на месте")
    func sameAccount() async throws {
        let harness = try await Self.withWaiting()

        await harness.copy.signedIn(as: CopyFixtures.owner)

        #expect(try await harness.store.records().count == 1)
        #expect(await harness.queue.state().operations.count == 1)
    }

    @Test("сессия, закрытая сервером (401), — копия и операции остаются; после входа тем же пользователем уходят")
    func serverEndedSession() async throws {
        let harness = try await Self.withWaiting()
        let answer = OperationReply.record(CopyFixtures.record("rec-1", seq: 0, categoryId: CopyFixtures.cafe))
        await harness.edits.script([OperationReply.sessionEnded, answer])

        await harness.queue.flush()
        #expect(harness.ended.value == [TestSettings.session])
        #expect(await harness.queue.state().operations.count == 1)
        #expect(try await harness.copy.record("rec-1")?.categoryId == CopyFixtures.cafe)

        // Signed in again as the same account: what waited goes
        harness.settings.signIn(SignInReply.newerSessionSecret, account: CopyFixtures.owner)
        await harness.copy.signedIn(as: CopyFixtures.owner)
        await harness.copy.afterSignIn()

        #expect(await harness.queue.state().operations.isEmpty)
        #expect(try await harness.store.record("rec-1")?.categoryId == CopyFixtures.cafe)
        let cookie = await harness.edits.requests.last?.value(forHTTPHeaderField: "Cookie")
        #expect(cookie == "daftar_session=\(SignInReply.newerSessionSecret)")
    }
}
