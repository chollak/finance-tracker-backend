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

        try await list.update("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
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

    @Test("без сессии «Стереть записи с телефона» — копии и правок сессии нет; фраза и оплата в очереди, токен и адрес целы; вкладка — вход")
    func eraseCopyWithoutSession() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        harness.settings.signIn(nil, account: nil)
        let list = harness.makeList()
        await list.reload()
        try await list.update("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
        let phrase = try await harness.queue.add("такси 18к")
        let payment = try await harness.queue.addPayment(
            PaymentInput(amount: "28\u{00A0}000,00\u{00A0}UZS", merchant: "Shop", card: "TBC Uzbekistan")
        )
        #expect(await harness.queue.state().operations.count == 1)
        #expect(list.hasCopy)

        await list.eraseCopy()

        #expect(try await harness.store.meta() == CopyMeta())
        #expect(try await harness.store.records().isEmpty)
        let state = await harness.queue.state()
        #expect(state.operations.isEmpty)
        #expect(state.captures.map(\.clientId) == [phrase.clientId, payment.clientId])
        #expect(state.captures.map(\.state) == [.pending, .pending])
        #expect(state.captures.last?.payment?.merchant == "Shop")
        // The token and the address stay: the queue still knows where to send, and sends both with the token
        #expect(harness.settings.configuration == ServerConfiguration(baseURL: TestSettings.address, token: TestSettings.token))
        await harness.queue.flush()
        let sent = await harness.queues.transport.requests
        #expect(sent.map { $0.url?.absoluteString } == [
            "https://kapelka-pc.example-tailnet.ts.net/api/quick-capture",
            "https://kapelka-pc.example-tailnet.ts.net/api/quick-capture/payment"
        ])
        #expect(sent.allSatisfy { $0.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == TestSettings.token })
        #expect(!list.hasCopy)
        #expect(list.days.isEmpty)
        #expect(RecordsTab.content(isSignedIn: false, hasCopy: list.hasCopy) == .signIn)
        // The settings offer it only while there is a copy to erase and no session
        #expect(AccountSection.offersErase(isSignedIn: false, hasCopy: true))
        #expect(!AccountSection.offersErase(isSignedIn: false, hasCopy: false))
        #expect(!AccountSection.offersErase(isSignedIn: true, hasCopy: true))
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
