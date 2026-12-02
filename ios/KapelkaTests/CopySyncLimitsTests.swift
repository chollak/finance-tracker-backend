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

    @Test("«Выйти», пока первая страница полной загрузки в пути, — во временный файл она не пишется")
    func erasedFirstPageInFlight() async throws {
        let harness = try SyncHarness(pageLimit: 2)
        await harness.seedServer()
        let staging = LocalStore(fileURL: harness.store.stagingURL)
        let sync = Self.sync(harness, staging: staging)
        let writes = CallCount()
        let watching = Self.count(await staging.changes(), into: writes)
        defer { watching.cancel() }
        let gate = Gate()
        await harness.server.failAfter(0, with: .held(gate, .http(200, body: Self.emptyPage)))

        let running = Task { await sync.resync() }
        #expect(await eventually { await harness.server.queries().count == 1 })
        try await harness.store.erase()
        gate.open()

        #expect(await running.value == .skipped)
        #expect(await harness.server.queries().count == 1)
        // The staging file is removed after a write too: only its watcher sees that one came
        #expect(await !eventually(timeout: .milliseconds(300)) { writes.value > 0 })
        #expect(!FileManager.default.fileExists(atPath: harness.store.stagingURL.path(percentEncoded: false)))
    }

    @Test("«Выйти» между страницами полной загрузки — следующая страница прежней сессии не просится")
    func erasedBetweenPagesOfFullLoad() async throws {
        let harness = try SyncHarness(pageLimit: 2)
        await harness.seedServer()
        let store = harness.store
        // Reading 1 is the start's; reading 2 comes with the first page, after its answer was checked
        let hook = NowHook(onCall: 2) { Self.eraseNow(store) }
        let sync = Self.sync(harness, now: hook.now)

        #expect(await sync.resync() == .skipped)

        #expect(await harness.server.queries().count == 1)
        #expect(try await store.meta() == CopyMeta())
    }

    @Test("отмена, пока пишется страница, — следующая не просится", arguments: [false, true])
    func cancelledWhileWriting(full: Bool) async throws {
        let harness = try SyncHarness(pageLimit: 2)
        await harness.seedServer()
        // The answer has come and the page is being written, so no cancelled request ends the run by itself. Reading 2
        // runs in the run's own task.
        let hook = NowHook(onCall: 2) { withUnsafeCurrentTask { $0?.cancel() } }
        let sync = Self.sync(harness, now: hook.now)

        let result = full ? await sync.resync() : await sync.sync(.pull)

        #expect(result == .failed(.later(.noAnswer)))
        #expect(await harness.server.queries().count == 1)
        // The page written stays in the copy; a full load cut short leaves the copy as it was
        #expect(try await harness.store.meta().cursor == (full ? 0 : 2))
    }

    @Test("фон, присоединившийся к синхронизации переднего плана, отменён — он перестаёт ждать, она идёт дальше")
    func joinedBackgroundCancelled() async throws {
        let harness = try SyncHarness(pageLimit: 2)
        await harness.seedServer()
        let gate = Gate()
        await harness.server.failAfter(0, with: .held(gate, .http(200, body: Self.emptyPage)))

        let foreground = Task { await harness.sync.sync(.pull) }
        #expect(await eventually { await harness.server.queries().count == 1 })
        let backgroundDone = CallCount()
        let background = Task {
            let result = await harness.sync.sync()
            backgroundDone.add()
            return result
        }
        #expect(await eventually { await harness.sync.joined == 1 })
        background.cancel()

        // The gate is still closed: the background left without waiting for the page
        #expect(await eventually { backgroundDone.value == 1 })
        gate.open()
        #expect(await background.value == .failed(.later(.noAnswer)))
        #expect(await foreground.value == .synced)
        #expect(await harness.sync.joined == 0)
        #expect(await harness.server.queries().map { $0["since"] } == ["0", "4"])
        #expect(try await harness.store.meta().cursor == 5)
    }

    /// A page that says there is more: the load would go on to the next one.
    private static let emptyPage = """
        {"success":true,"data":{"epoch":"epoch-1","cursor":4,"hasMore":true,"reset":false,"transactions":[],\
        "accounts":[],"moves":[],"categories":[],"deleted":[],"settings":null,"usdRate":null,"checks":null}}
        """

    /// The harness's copy and server with another clock or staging file.
    private static func sync(
        _ harness: SyncHarness,
        now: @escaping @Sendable () -> Date = { Date() },
        staging: LocalStore? = nil
    ) -> CopySync {
        let settings = harness.settings
        return CopySync(
            store: harness.store,
            client: SyncClient(configuration: { settings.recordsAccess }, transport: harness.server),
            now: now,
            pageLimit: 2,
            staging: staging
        )
    }

    /// Counts what `changes` yields until cancelled.
    private static func count(_ changes: AsyncStream<Void>, into count: CallCount) -> Task<Void, Never> {
        Task {
            for await _ in changes {
                count.add()
            }
        }
    }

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

/// A `now` of the synchronisation that does `action` on its `call`-th reading: a moment inside the run the test cannot
/// reach otherwise.
final class NowHook: @unchecked Sendable {
    private let lock = NSLock()
    private var calls = 0
    private let call: Int
    private let action: @Sendable () -> Void

    init(onCall call: Int, _ action: @escaping @Sendable () -> Void) {
        self.call = call
        self.action = action
    }

    var now: @Sendable () -> Date {
        { [self] in
            let hit = lock.withLock {
                calls += 1
                return calls == call
            }
            if hit { action() }
            return Date()
        }
    }
}
