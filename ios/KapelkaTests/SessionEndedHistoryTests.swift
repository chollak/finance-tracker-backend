import Foundation
import Testing
@testable import Kapelka

/// The session ended by the server (#499, `ios-offline-sync.md`, «Сессия кончилась»): «Записи» keep the copy on screen
/// with «Войдите снова, чтобы правки ушли» over it; an edit waits in the queue and goes after the sign-in.
@MainActor
@Suite("Записи: сессия кончилась — история из копии (#499)")
struct SessionEndedHistoryTests {
    @Test("401 — копия на экране, над ней заметка со входом; правка ждёт в очереди и уходит после входа")
    func copyStaysAndEditGoesAfterSignIn() async throws {
        let edited = CopyFixtures.record("rec-1", seq: 0, categoryId: CopyFixtures.cafe)
        let harness = try OfflineHarness(edits: [OperationReply.record(edited)])
        try await harness.seeded()
        let list = harness.makeList()
        await list.rootViewChanged(onScreen: true)
        #expect(RecordsTab.content(isSignedIn: true, hasCopy: list.hasCopy) == .records)

        // The server no longer takes the session: the client forgets it, as `SignInClient.forget(ifStill:)` does
        await harness.server.interrupt([OperationReply.sessionEnded])
        await list.refresh(pulled: true)
        #expect(harness.ended.value == [TestSettings.session])
        harness.settings.signIn(nil, account: nil)
        await list.refresh(pulled: true)

        #expect(list.screen == .list)
        #expect(list.titles == ["кофе"])
        #expect(list.hasCopy)
        #expect(RecordsTab.content(isSignedIn: false, hasCopy: list.hasCopy) == .signedOutCopy)
        #expect(RecordsTab.signInNote == "Войдите снова, чтобы правки ушли")

        try await list.setCategory(CopyFixtures.cafe, of: "rec-1")
        await harness.queue.flush()
        #expect(await harness.edits.requests.isEmpty)
        #expect(await harness.queue.state().operations.count == 1)
        #expect(list.days.first?.rows.first?.line.name == "Кафе")

        harness.settings.signIn(TestSettings.session, account: TestSettings.account)
        await harness.copy.afterSignIn()

        #expect(await harness.sentRoutes() == ["PUT /api/transactions/rec-1"])
        #expect(await harness.queue.state().operations.isEmpty)
    }

    @Test("нет копии и нет сессии — вкладка показывает вход")
    func noCopySignIn() async throws {
        let harness = try OfflineHarness()
        let list = harness.makeList()
        harness.settings.signIn(nil, account: nil)

        await list.rootViewChanged(onScreen: true)

        #expect(!list.hasCopy)
        #expect(RecordsTab.content(isSignedIn: false, hasCopy: list.hasCopy) == .signIn)
    }

    @Test("копия читается и без открытой вкладки — после перезапуска без сессии вкладка сразу из копии")
    func copyReadWithoutSession() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        harness.settings.signIn(nil, account: nil)
        let list = harness.makeList()
        #expect(!list.hasCopy)

        await list.reload()

        #expect(list.hasCopy)
        #expect(list.titles == ["кофе"])
    }
}
