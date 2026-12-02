import Foundation
import Testing
@testable import Kapelka

/// Where a synchronisation stops (#481, review of PR #490): the background's budget, and «Выйти» or another account
/// while it runs — nothing of the account before is written after the erase.
@Suite("Синхронизация копии: бюджет фона и стирание посреди (#481)")
struct CopySyncLimitsTests {
    @Test("фон: синхронизация останавливается по бюджету, копия — до последней целой страницы")
    func backgroundBudget() async throws {
        let sync = try SyncHarness(pageLimit: 2)
        await sync.seedServer()
        let gate = Gate()
        // The second page never comes: a sleeping PC keeps the request open
        await sync.server.failAfter(1, with: .held(gate, .failure(.timedOut)))
        let queues = try QueueHarness()
        let queue = queues.makeQueue()
        let scheduler = FakeRefreshScheduler()
        let clock = queues.clock
        let background = BackgroundSend(
            queue: queue,
            scheduler: scheduler,
            sync: { await sync.sync.sync() },
            now: { clock.now },
            budget: .milliseconds(200)
        )

        let started = ContinuousClock.now
        await background.run()
        let took = ContinuousClock.now - started
        gate.open()

        #expect(took < .seconds(2))
        #expect(await sync.server.queries().map { $0["since"] } == ["0", "2"])
        let meta = try await sync.store.meta()
        #expect(meta.cursor == 2)
        #expect(meta.epoch == "epoch-1")
        // The first page whole: its account and category, no record yet
        #expect(try await sync.store.accounts().count == 1)
        #expect(try await sync.store.records().isEmpty)
        #expect(await sync.sync.isSyncing == false)
    }

    @Test("операции, ждущие входа, не держат фон; с сессией — держат", arguments: [false, true])
    func operationsWaitForSession(signedIn: Bool) async throws {
        let queues = try QueueHarness()
        let queue = queues.makeQueue()
        try await queue.addOperation(RecordOperation(
            id: UUID(), recordId: "rec-1", owner: CopyFixtures.owner, action: .delete, queuedAt: queues.clock.now
        ))
        let scheduler = FakeRefreshScheduler()
        let clock = queues.clock

        await BackgroundSend(queue: queue, scheduler: scheduler, hasSession: { signedIn }, now: { clock.now }).schedule()

        let expected: FakeRefreshScheduler.Call = signedIn
            ? .submit(BackgroundSend.taskIdentifier, clock.now.addingTimeInterval(BackgroundSend.earliestDelay))
            : .cancel(BackgroundSend.taskIdentifier)
        #expect(scheduler.calls == [expected])
    }

    @Test("отменённая синхронизация не просит следующую страницу")
    func cancelledBetweenPages() async throws {
        let harness = try SyncHarness(pageLimit: 2)
        await harness.seedServer()
        let gate = Gate()
        await harness.server.failAfter(1, with: .held(gate, .failure(.timedOut)))

        let running = Task { await harness.sync.sync() }
        #expect(await eventually { await harness.server.queries().count == 2 })
        running.cancel()
        let result = await running.value
        gate.open()

        #expect(result == .failed(.later(.noAnswer)))
        #expect(await harness.server.queries().count == 2)
        #expect(try await harness.store.meta().cursor == 2)
    }

    @Test("«Выйти» в самом начале синхронизации — в стёртую копию прежняя сессия ничего не пишет")
    func erasedAsItStarts() async throws {
        let harness = try SyncHarness(pageLimit: 10)
        await harness.seedServer()
        let store = harness.store
        let settings = harness.settings
        let erasedOnce = CallCount()
        // «Выйти» lands right after the synchronisation read the session, before it read the copy
        let sync = CopySync(
            store: store,
            client: SyncClient(
                configuration: {
                    let access = settings.recordsAccess
                    if erasedOnce.value == 0 {
                        erasedOnce.add()
                        Self.eraseNow(store)
                    }
                    return access
                },
                transport: harness.server
            ),
            pageLimit: 10
        )

        #expect(await sync.sync() == .skipped)

        #expect(try await store.meta() == CopyMeta())
        #expect(try await store.records().isEmpty)
    }

    @Test("«Выйти» посреди полной загрузки — следующая страница не просится, временного файла нет")
    func erasedDuringFullLoad() async throws {
        let harness = try SyncHarness(pageLimit: 2)
        await harness.seedServer()
        let gate = Gate()
        await harness.server.failAfter(1, with: .held(gate, .http(200, body: Self.emptyPage)))

        let running = Task { await harness.sync.resync() }
        #expect(await eventually { await harness.server.queries().count == 2 })
        try await harness.store.erase()
        gate.open()

        #expect(await running.value == .skipped)
        #expect(await harness.server.queries().count == 2)
        #expect(try await harness.store.meta() == CopyMeta())
        let staging = harness.stores.folder.appending(path: "store.loading.sqlite")
        #expect(!FileManager.default.fileExists(atPath: staging.path(percentEncoded: false)))
    }

    /// A page that says there is more: the load would go on to the next one.
    private static let emptyPage = """
        {"success":true,"data":{"epoch":"epoch-1","cursor":4,"hasMore":true,"reset":false,"transactions":[],\
        "accounts":[],"moves":[],"categories":[],"deleted":[],"settings":null,"usdRate":null,"checks":null}}
        """

    /// Erases the copy and waits for it, from a synchronous closure: the tests pool has more than one thread.
    private static func eraseNow(_ store: LocalStore) {
        let done = DispatchSemaphore(value: 0)
        Task.detached {
            try? await store.erase()
            done.signal()
        }
        done.wait()
    }
}
