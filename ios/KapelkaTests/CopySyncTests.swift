import Foundation
import Testing
@testable import Kapelka

/// The copy and its synchronisation over the contract's server (#481, `ios-offline-sync.md`, раздел 2).
final class SyncHarness: Sendable {
    let stores: StoreHarness
    let server = FakeSyncServer()
    let settings = TestSettings()
    let clock = TestClock()
    let ended = EndedSessions()
    let accountChanges = CallCount()
    let sync: CopySync

    init(pageLimit: Int = 2, synced: @escaping @Sendable () async -> Void = {}) throws {
        stores = try StoreHarness()
        let settings = settings
        let ended = ended
        let changes = accountChanges
        let clock = clock
        sync = CopySync(
            store: stores.store,
            client: SyncClient(
                configuration: { settings.recordsAccess },
                transport: server,
                signedOut: { ended.add($0) }
            ),
            now: { clock.now },
            pageLimit: pageLimit,
            accountChanged: { _ in changes.add() },
            synced: synced
        )
    }

    var store: LocalStore { stores.store }

    /// Three records of the user, an account and a category: 5 numbers.
    func seedServer() async {
        await server.putAccount()
        await server.putCategory(CopyFixtures.food, name: "Продукты")
        for index in 1...3 {
            await server.put(CopyFixtures.record("rec-\(index)", seq: 0, date: "2026-12-0\(index)"))
        }
    }
}

final class EndedSessions: @unchecked Sendable {
    private let lock = NSLock()
    private var sessions: [String] = []
    var value: [String] { lock.withLock { sessions } }
    func add(_ session: String) { lock.withLock { sessions.append(session) } }
}

final class CallCount: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    var value: Int { lock.withLock { count } }
    func add() { lock.withLock { count += 1 } }
}

@Suite("Синхронизация копии: GET /api/sync (#481)")
struct CopySyncTests {
    @Test("первая загрузка — страницами; курсор последней страницы = S, хотя последние номера чужие")
    func firstLoad() async throws {
        let harness = try SyncHarness(pageLimit: 2)
        await harness.seedServer()
        await harness.server.othersWrite(4)

        #expect(await harness.sync.sync() == .synced)

        let queries = await harness.server.queries()
        #expect(queries.map { $0["since"] } == ["0", "2", "4"])
        #expect(queries.map { $0["epoch"] } == [nil, "epoch-1", "epoch-1"])
        #expect(queries.allSatisfy { $0["limit"] == "2" })
        let meta = try await harness.store.meta()
        #expect(meta.cursor == 9)
        #expect(meta.epoch == "epoch-1")
        #expect(meta.owner == CopyFixtures.owner)
        #expect(meta.syncedAt == harness.clock.now)
        #expect(try await harness.store.records().map(\.id) == ["rec-3", "rec-2", "rec-1"])
        #expect(try await harness.store.accounts().count == 1)
        #expect(try await harness.store.checks() != nil)
        let cookie = try #require(await harness.server.requests.first?.value(forHTTPHeaderField: "Cookie"))
        #expect(cookie == "daftar_session=\(TestSettings.session)")
    }

    @Test("обрыв посреди загрузки — записанные страницы остаются, следующая синхронизация продолжает с курсора")
    func interruptedAndContinued() async throws {
        let harness = try SyncHarness(pageLimit: 2)
        await harness.seedServer()
        await harness.server.failAfter(1, with: .failure(.notConnectedToInternet))

        #expect(await harness.sync.sync() == .failed(.later(.offline)))
        #expect(try await harness.store.meta().cursor == 2)
        #expect(try await harness.store.meta().hasCopy)

        harness.clock.advance(by: CopySync.minimumInterval)
        #expect(await harness.sync.sync() == .synced)
        #expect(await harness.server.queries().map { $0["since"] } == ["0", "2", "2", "4"])
        #expect(try await harness.store.records().count == 3)
        #expect(try await harness.store.meta().cursor == 5)
    }

    @Test("дальше — только изменения после курсора: правка, новое удаление и надгробие")
    func changesAfterCursor() async throws {
        let harness = try SyncHarness(pageLimit: 10)
        await harness.seedServer()
        #expect(await harness.sync.sync() == .synced)

        await harness.server.put(CopyFixtures.record("rec-1", seq: 0, categoryId: CopyFixtures.cafe, date: "2026-12-01"))
        await harness.server.put(CopyFixtures.record("rec-2", seq: 0, date: "2026-12-02", deletedAt: "2026-12-02T12:00:00.000Z"))
        await harness.server.remove("transaction", "rec-3")
        harness.clock.advance(by: CopySync.minimumInterval)
        #expect(await harness.sync.sync() == .synced)

        #expect(await harness.server.queries().last?["since"] == "5")
        #expect(try await harness.store.record("rec-1")?.categoryId == CopyFixtures.cafe)
        #expect(try await harness.store.record("rec-2")?.isDeleted == true)
        #expect(try await harness.store.record("rec-3") == nil)
        #expect(try await harness.store.meta().cursor == 8)
    }

    @Test(
        "reset — копия загружается заново с 0: другой epoch, стёртое надгробие, база старше курсора",
        arguments: ["epoch", "purged", "older"]
    )
    func reset(reason: String) async throws {
        let harness = try SyncHarness(pageLimit: 10)
        await harness.seedServer()
        #expect(await harness.sync.sync() == .synced)
        #expect(try await harness.store.meta().cursor == 5)
        switch reason {
        case "epoch": await harness.server.newEpoch("epoch-2")
        case "purged": await harness.server.setPurged(7)
        default: await harness.server.rollBack(to: 3)
        }
        await harness.server.put(CopyFixtures.record("rec-9", seq: 0, date: "2026-12-09"))

        harness.clock.advance(by: CopySync.minimumInterval)
        #expect(await harness.sync.sync() == .synced)

        let queries = await harness.server.queries()
        #expect(queries.suffix(2).map { $0["since"] } == ["5", "0"])
        let meta = try await harness.store.meta()
        #expect(meta.epoch == (reason == "epoch" ? "epoch-2" : "epoch-1"))
        #expect(meta.cursor == (await harness.server.counter))
        #expect(try await harness.store.record("rec-9") != nil)
        #expect(!FileManager.default.fileExists(atPath: harness.stores.folder.appending(path: "store.loading.sqlite").path()))
    }

    @Test("полная загрузка, оборванная на середине, оставляет старую копию целой")
    func resetCutShort() async throws {
        let harness = try SyncHarness(pageLimit: 2)
        await harness.seedServer()
        #expect(await harness.sync.sync() == .synced)
        await harness.server.newEpoch("epoch-2")
        // The reset answered, the first page of the full load too, then no network
        await harness.server.failAfter(2, with: .failure(.notConnectedToInternet))

        harness.clock.advance(by: CopySync.minimumInterval)
        let result = await harness.sync.sync()
        #expect(result == .failed(.later(.offline)))
        #expect(try await harness.store.records().count == 3)
        #expect(try await harness.store.meta().epoch == "epoch-1")
    }

    @Test("сама по себе — не чаще раза в 10 секунд; «потянуть вниз» — когда угодно")
    func notTooOften() async throws {
        let harness = try SyncHarness(pageLimit: 10)
        await harness.seedServer()
        #expect(await harness.sync.sync() == .synced)
        harness.clock.advance(by: 9)
        #expect(await harness.sync.sync() == .skipped)
        #expect(await harness.sync.sync(.pull) == .synced)
        harness.clock.advance(by: 9)
        #expect(await harness.sync.sync() == .skipped)
        harness.clock.advance(by: 1)
        #expect(await harness.sync.sync() == .synced)
        #expect(await harness.server.requests.count == 3)
    }

    @Test("одна за раз: вызов во время синхронизации ждёт её же")
    func oneAtATime() async throws {
        let harness = try SyncHarness(pageLimit: 10)
        await harness.seedServer()
        let gate = Gate()
        await harness.server.interrupt([.held(gate, .failure(.timedOut))])
        let first = Task { await harness.sync.sync(.pull) }
        #expect(await eventually { await harness.server.requests.count == 1 })
        #expect(await harness.sync.isSyncing)
        let second = Task { await harness.sync.sync(.pull) }
        #expect(await eventually { await harness.sync.joined == 1 })
        gate.open()
        #expect(await first.value == .failed(.later(.noAnswer)))
        #expect(await second.value == .failed(.later(.noAnswer)))
        #expect(await harness.server.requests.count == 1)
    }

    @Test("429 — пауза по Retry-After, «потянуть вниз» тоже ждёт")
    func busy() async throws {
        let harness = try SyncHarness(pageLimit: 10)
        await harness.seedServer()
        await harness.server.interrupt([.http(429, body: "", headers: ["Retry-After": "30"])])
        #expect(await harness.sync.sync() == .failed(.busy(after: 30)))
        harness.clock.advance(by: 20)
        #expect(await harness.sync.sync(.pull) == .failed(.busy(after: 10)))
        harness.clock.advance(by: 10)
        #expect(await harness.sync.sync(.pull) == .synced)
        #expect(await harness.server.requests.count == 2)
    }

    @Test("сервер без /api/sync (404) — копии нет")
    func unsupported() async throws {
        let harness = try SyncHarness()
        await harness.server.interrupt([.http(404, body: #"{"success":false,"error":"Route /api/sync not found"}"#)])
        #expect(await harness.sync.sync() == .failed(.unsupported))
        #expect(try await !harness.store.meta().hasCopy)
    }

    @Test("сессия, закрытая сервером (401), копию оставляет; сессия забывается")
    func signedOutKeepsCopy() async throws {
        let harness = try SyncHarness(pageLimit: 10)
        await harness.seedServer()
        #expect(await harness.sync.sync() == .synced)
        await harness.server.interrupt([.http(401, body: #"{"success":false,"error":"Authentication required","code":"AUTH_REQUIRED"}"#)])
        harness.clock.advance(by: CopySync.minimumInterval)

        #expect(await harness.sync.sync() == .failed(.signedOut))
        #expect(harness.ended.value == [TestSettings.session])
        #expect(try await harness.store.records().count == 3)
        #expect(try await harness.store.meta().hasCopy)
    }

    @Test("без сессии или без аккаунта сессии — ничего не запрашивается")
    func noSessionNoRequest() async throws {
        let harness = try SyncHarness()
        harness.settings.signIn(nil, account: nil)
        #expect(await harness.sync.sync(.pull) == .failed(.signedOut))
        harness.settings.signIn(TestSettings.session, account: nil)
        #expect(await harness.sync.sync(.pull) == .failed(.noAccount))
        #expect(await harness.server.requests.isEmpty)
    }

    @Test("вход другим пользователем — копия прежнего стирается до первой страницы нового")
    func otherAccount() async throws {
        let harness = try SyncHarness(pageLimit: 10)
        await harness.seedServer()
        #expect(await harness.sync.sync() == .synced)
        harness.settings.signIn(SignInReply.newerSessionSecret, account: CopyFixtures.otherOwner)
        await harness.server.serve(CopyFixtures.otherOwner)
        await harness.server.put(CopyFixtures.record("theirs-1", seq: 0), user: CopyFixtures.otherOwner)

        #expect(await harness.sync.sync(.pull) == .synced)
        #expect(harness.accountChanges.value == 1)
        #expect(await harness.server.queries().last?["since"] == "0")
        #expect(try await harness.store.meta().owner == CopyFixtures.otherOwner)
        #expect(try await harness.store.records().map(\.id) == ["theirs-1"])
    }
}

private extension FakeSyncServer {
    func setPurged(_ value: Int) {
        purgedSeq = value
    }

    /// The database restored from an older backup with the same `epoch`: the counter is behind the phone's cursor.
    func rollBack(to seq: Int) {
        let kept = rows.filter { $0.seq <= seq }
        restore(rows: kept, counter: seq)
    }
}
