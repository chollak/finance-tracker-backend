import Foundation
import os

/// What asked for a synchronisation (`ios-offline-sync.md`, «Когда телефон синхронизируется»).
enum SyncTrigger: Sendable {
    /// The app opened or came back, a new network, the queue of operations emptied, a background refresh, a sign-in:
    /// not more often than once in `CopySync.minimumInterval`.
    case automatic
    /// «Потянуть вниз» in the history: whenever asked.
    case pull
}

/// How a synchronisation ended.
enum SyncResult: Equatable, Sendable {
    /// The copy is up to the server's counter.
    case synced
    /// Not run: too soon after the last one, or the copy was erased while it ran.
    case skipped
    case failed(SyncFailure)
}

/// Brings the copy up to the server by `GET /api/sync`, page after page (#481, раздел 2): each page with its cursor and
/// `epoch` in one transaction, so one cut short goes on from there; `reset` loads everything again. One at a time: a
/// call while one runs waits for it.
actor CopySync {
    /// Not more often by itself: a new network and the app coming back often come together.
    static let minimumInterval: TimeInterval = 10

    private static let logger = Logger(subsystem: "kapelka", category: "copy-sync")

    private let store: LocalStore
    private let client: SyncClient
    /// The copy of a full load, adopted whole when it is (`LocalStore.adopt`).
    private let staging: LocalStore
    private let now: @Sendable () -> Date
    private let pageLimit: Int
    /// Another account signed in on this phone: the copy is erased here, the rest of the one before by this
    /// (`OfflineCopy.accountChanged`).
    private let accountChanged: @Sendable (_ account: String) async -> Void
    /// After a synchronisation that brought the copy up to the server — not after a full load asked by `resync`: the
    /// check of its sums against `checks` (#482, `BalanceReconciler`), which may ask for one. It runs on its own: the
    /// synchronisation, «потянуть вниз» and the background do not wait for it and the whole history it may load (#500).
    private let synced: @Sendable () async -> Void

    private var running: Task<SyncResult, Never>?
    /// The run is a full load (`resync`).
    private var runningFull = false
    /// The check the last synchronisation started.
    private var check: Task<Void, Never>?
    /// Calls waiting for the synchronisation that runs: they get its result.
    private(set) var joined = 0
    private var lastStarted: Date?
    /// After 429: nothing before this moment.
    private var notBefore: Date?

    init(
        store: LocalStore,
        client: SyncClient,
        now: @escaping @Sendable () -> Date = { Date() },
        pageLimit: Int = SyncClient.pageLimit,
        accountChanged: @escaping @Sendable (_ account: String) async -> Void = { _ in },
        synced: @escaping @Sendable () async -> Void = {},
        staging: LocalStore? = nil
    ) {
        self.store = store
        self.client = client
        self.staging = staging ?? LocalStore(fileURL: store.stagingURL)
        self.now = now
        self.pageLimit = pageLimit
        self.accountChanged = accountChanged
        self.synced = synced
    }

    /// A synchronisation runs now: «Обновляю…» for the screens.
    var isSyncing: Bool { running != nil }

    /// Until the check started by the last synchronisation is over. Only the last one: a newer synchronisation puts its
    /// check in the place of the one before, which may still run. That is safe — the reconciler runs one check at a
    /// time, so the newer one answers `.matched` at once while the older goes on — but a test with two synchronisations
    /// in a row may get here before the first check is over (#521).
    func checked() async {
        await check?.value
    }

    /// Brings the copy up to the server from its cursor.
    @discardableResult
    func sync(_ trigger: SyncTrigger = .automatic) async -> SyncResult {
        await start(trigger, full: false)
    }

    /// Loads the whole copy again from 0 into a new file and puts it in the place of the old one (раздел 5: the
    /// numbers did not match the server's). The screens keep the old copy until the new one is whole.
    @discardableResult
    func resync() async -> SyncResult {
        await start(.pull, full: true)
    }

    /// The caller that started the run, cancelled — the background out of its budget — cancels it: it stops before its
    /// next request, the copy at its last whole page (раздел 2). A caller that joined it, cancelled, only stops waiting
    /// (`SyncWait`, #493): the background that joined «потянуть вниз» leaves it running. A full load asked while a
    /// synchronisation from the cursor runs is not that one: it waits for it, then loads (#500).
    private func start(_ trigger: SyncTrigger, full: Bool) async -> SyncResult {
        if let running {
            let joinsFull = runningFull
            joined += 1
            let result = await SyncWait.result(of: running)
            joined -= 1
            guard full, !joinsFull, !Task.isCancelled else { return result }
            return await start(trigger, full: true)
        }
        let moment = now()
        if let notBefore, notBefore > moment {
            return .failed(.busy(after: notBefore.timeIntervalSince(moment)))
        }
        if trigger == .automatic, let lastStarted, moment.timeIntervalSince(lastStarted) < Self.minimumInterval {
            return .skipped
        }
        lastStarted = moment
        let run = Task { await self.run(full: full) }
        running = run
        runningFull = full
        let result = await withTaskCancellationHandler {
            await run.value
        } onCancel: {
            run.cancel()
        }
        running = nil
        runningFull = false
        if case let .failed(.busy(after)) = result {
            notBefore = now().addingTimeInterval(after)
        }
        if !full, result == .synced {
            // Not a child of this call: the background's budget running out does not cut the check short
            check = Task { [synced] in await synced() }
        }
        return result
    }

    /// The screens hear of the pages once, when the run is over (#659): a first load of 30 000 records is 60 pages,
    /// and a wake each would read and lay out «Записи» and «Главную» 60 times, each time longer.
    private func run(full: Bool) async -> SyncResult {
        let result = await attempt(full: full)
        await store.settle()
        return result
    }

    private func attempt(full: Bool) async -> SyncResult {
        // Before the session is read: «Выйти» forgets the session, then erases the copy, so an erase after this moment
        // is seen by every write, and one before it left no session to read
        var generation = await store.generation
        guard let access = client.configuration() else { return .failed(.notConfigured) }
        guard access.session != nil else { return .failed(.signedOut) }
        guard let account = access.account else { return .failed(.noAccount) }
        do {
            var meta = try await store.meta()
            if let owner = meta.owner, owner != account {
                // Another account on this phone: nothing of the one before stays (раздел 1)
                generation = try await store.erase()
                await discardStaging()
                await accountChanged(account)
                meta = CopyMeta()
            }
            if full {
                return try await loadAll(access: access, account: account, generation: generation)
            }
            return try await follow(meta, access: access, account: account, generation: generation)
        } catch let failure as SyncFailure {
            return .failed(failure)
        } catch {
            Self.logger.error("Sync: the copy is not writable: \(String(describing: error), privacy: .public)")
            return .failed(.store)
        }
    }

    /// Page after page from the copy's cursor; `reset` turns into a full load.
    private func follow(_ meta: CopyMeta, access: RecordsAccess, account: String, generation: Int) async throws -> SyncResult {
        var cursor = meta.cursor
        var epoch = meta.epoch
        while true {
            try Self.goOn()
            // Before the request: a phrase's records put in the copy while the page is on its way are not in its checks
            let asked = await store.revision
            let page = try await client.page(since: cursor, epoch: epoch, limit: pageLimit, access: access)
            if page.reset {
                Self.logger.notice("Sync: the server asks for a full load")
                return try await loadAll(access: access, account: account, generation: generation)
            }
            guard try await store.apply(page, owner: account, generation: generation, at: now(), unchangedSince: asked)
            else { return .skipped }
            guard page.hasMore else { return .synced }
            // A page that does not move the cursor would be asked for forever
            guard page.cursor > cursor else { throw SyncFailure.later(.noAnswer) }
            (cursor, epoch) = (page.cursor, page.epoch)
        }
    }

    /// The file of a full load goes with the copy erased (раздел 1): closed, then removed — one cut short, the app killed
    /// in the middle, or one running now, which the erase's `generation` stops before its next page (#679).
    func discardStaging() async {
        await staging.removeFile()
    }

    /// Everything from 0 into the staging file, then adopted whole. Cut short — the staging file goes, the copy stays.
    private func loadAll(access: RecordsAccess, account: String, generation: Int) async throws -> SyncResult {
        await staging.removeFile()
        do {
            let result = try await loadPages(access: access, account: account, generation: generation)
            await staging.removeFile()
            return result
        } catch {
            await staging.removeFile()
            // Erased meanwhile: the staging file went from under the load — not a failure, nothing is wanted
            if await store.generation != generation { return .skipped }
            throw error
        }
    }

    private func loadPages(access: RecordsAccess, account: String, generation: Int) async throws -> SyncResult {
        var cursor = 0
        var epoch: String?
        while true {
            try Self.goOn()
            // Erased meanwhile: the pages of the account before are not even loaded
            guard await store.generation == generation else { return .skipped }
            let page = try await client.page(since: cursor, epoch: epoch, limit: pageLimit, access: access)
            // Erased while the page came: it is not written even into the staging file, which goes with the erase
            guard await store.generation == generation else { return .skipped }
            // A cursor of 0 never resets; one that does is not the server of this contract
            guard !page.reset else { throw SyncFailure.later(.noAnswer) }
            try await staging.apply(page, owner: account, generation: staging.generation, at: now())
            guard page.hasMore else { break }
            guard page.cursor > cursor else { throw SyncFailure.later(.noAnswer) }
            (cursor, epoch) = (page.cursor, page.epoch)
        }
        guard try await store.adopt(staging.fileURL, generation: generation) else { return .skipped }
        return .synced
    }

    /// Cancelled — the background's budget ran out: no next request. What is written stays, whole pages only. A
    /// request cancelled in flight ends the run by itself; this stops one cancelled after its answer came, while the
    /// page was written.
    private static func goOn() throws(SyncFailure) {
        if Task.isCancelled {
            logger.info("Sync: cancelled between pages")
            throw .later(.noAnswer)
        }
    }
}
