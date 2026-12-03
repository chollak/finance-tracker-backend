import Foundation
import Testing
@testable import Kapelka

/// Whose the copy is (#481, `ios-offline-sync.md`, раздел 1): «Выйти» and another account erase it with the session's
/// operations; phrases stay; a session the server ended keeps both.
@Suite("Копия по пользователю: «Выйти», другой аккаунт, сессия кончилась (#481)")
struct CopyAccountTests {
    private static let offline = FakeTransport.Reply.failure(.notConnectedToInternet)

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

    @Test("вход другим пользователем — заметки о правках прежнего тоже стёрты")
    func otherAccountNotes() async throws {
        let harness = try OfflineHarness(edits: [OperationReply.gone])
        try await harness.seeded()
        try await harness.copy.edit("rec-1", [.description: .string("латте")])
        await harness.queue.flush()
        #expect(await harness.queue.state().notes.count == 1)

        #expect(await harness.copy.signedIn(as: CopyFixtures.otherOwner))

        #expect(await harness.queue.state().notes.isEmpty)
    }

    @Test("другой аккаунт, замеченный синхронизацией, — то же правило: операции и заметки прежнего стёрты")
    func otherAccountBySync() async throws {
        let harness = try OfflineHarness(edits: [OperationReply.gone, Self.offline])
        try await harness.seeded()
        try await harness.copy.edit("rec-1", [.description: .string("латте")])
        await harness.queue.flush()
        try await harness.copy.delete("rec-1")
        await harness.queue.flush()
        #expect(await harness.queue.state().notes.count == 1)
        #expect(await harness.queue.state().operations.count == 1)

        // The session of another account came without a sign-in the app saw
        harness.settings.signIn(SignInReply.newerSessionSecret, account: CopyFixtures.otherOwner)
        await harness.server.serve(CopyFixtures.otherOwner)
        #expect(await harness.sync.sync(.pull) == .synced)

        let state = await harness.queue.state()
        #expect(state.notes.isEmpty)
        #expect(state.operations.isEmpty)
    }

    @Test(
        "«Выйти» и другой аккаунт убирают и временный файл полной загрузки",
        arguments: [true, false]
    )
    func stagingGoes(signOut: Bool) async throws {
        let harness = try await Self.withWaiting()
        let folder = harness.stores.folder
        for name in ["store.loading.sqlite", "store.loading.sqlite-journal"] {
            try Data("записи прежнего".utf8).write(to: folder.appending(path: name))
        }

        if signOut {
            await harness.copy.signedOut()
        } else {
            await harness.copy.signedIn(as: CopyFixtures.otherOwner)
        }

        let left = try FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))
        #expect(!left.contains { $0.hasPrefix("store.loading") })
    }

    /// How the copy of the account before goes (раздел 1).
    enum CopyGoes: CaseIterable, Sendable {
        case signOut, otherSignIn, otherBySync
    }

    @Test("числа сервера на главной уходят вместе с копией: «Выйти», вход другим, другой аккаунт в синхронизации (#521)",
          arguments: CopyGoes.allCases)
    func serverNumbersGo(_ way: CopyGoes) async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        harness.balanceCheck.setServerNumbers(ServerNumbers(owner: CopyFixtures.owner, cursor: 10))

        switch way {
        case .signOut:
            await harness.copy.signedOut()
        case .otherSignIn:
            await harness.copy.signedIn(as: CopyFixtures.otherOwner)
        case .otherBySync:
            harness.settings.signIn(SignInReply.newerSessionSecret, account: CopyFixtures.otherOwner)
            await harness.server.serve(CopyFixtures.otherOwner)
            #expect(await harness.sync.sync(.pull) == .synced)
        }

        #expect(harness.balanceCheck.serverNumbers() == nil)
    }

    @Test("вход тем же пользователем — числа сервера на главной остаются (#521)")
    func serverNumbersStayForSameAccount() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        harness.balanceCheck.setServerNumbers(ServerNumbers(owner: CopyFixtures.owner, cursor: 10))

        await harness.copy.signedIn(as: CopyFixtures.owner)
        #expect(await harness.sync.sync(.pull) == .synced)

        #expect(harness.balanceCheck.serverNumbers() == ServerNumbers(owner: CopyFixtures.owner, cursor: 10))
    }

    @Test("вход тем же пользователем — копия и операции на месте")
    func sameAccount() async throws {
        let harness = try await Self.withWaiting()

        #expect(await harness.copy.signedIn(as: CopyFixtures.owner) == false)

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
