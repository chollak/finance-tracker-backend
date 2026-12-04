import Foundation
import Testing
@testable import Kapelka

/// The first synchronisation of a long history and the synchronisations after it wake the screens once, not once a page
/// (#659, `ios/UX.md` «Без лагов»).
@Suite("Первый синк: одно уведомление экранов (#659)")
struct FirstSyncTests {
    /// How many times the screens were woken: each wake reloads «Записи» and «Главную».
    private final class Wakes: Sendable {
        let count = CallCount()
        let watching: Task<Void, Never>

        /// `reading`: each wake reads the whole history, as «Записи» do.
        init(_ store: LocalStore, reading: Bool = false) async {
            let changes = await store.changes()
            let count = count
            watching = Task {
                for await _ in changes {
                    count.add()
                    if reading {
                        _ = try? await store.records()
                    }
                }
            }
        }

        /// Exactly `expected` came, and no other within a moment after.
        func settled(at expected: Int) async -> Bool {
            let count = count
            guard await eventually(timeout: .seconds(5), { count.value >= expected }) else { return false }
            return await !eventually(timeout: .milliseconds(300)) { count.value > expected }
        }

        deinit {
            watching.cancel()
        }
    }

    @Test("30 000 записей страницами по 500 — экраны просыпаются один раз, после последней страницы")
    func thirtyThousandRecords() async throws {
        let harness = try SyncHarness(pageLimit: SyncClient.pageLimit)
        await harness.server.putAccount()
        await harness.server.putCategory(CopyFixtures.food, name: "Продукты")
        let records = (0..<30_000).map { index in
            CopyFixtures.record("rec-\(index)", seq: 0, date: "2026-\(10 + index % 3)-\(String(format: "%02d", 1 + index % 28))")
        }
        await harness.server.putNew(records)
        let wakes = await Wakes(harness.store, reading: true)

        let clock = ContinuousClock()
        let started = clock.now
        let result = await harness.sync.sync()
        let elapsed = started.duration(to: clock.now)
        #expect(await wakes.settled(at: 1))
        print("#659 first sync of 30 000 records in pages of \(SyncClient.pageLimit), a screen reading on each wake: "
            + "\(elapsed), woken \(wakes.count.value) times")

        #expect(result == .synced)
        #expect(await harness.server.queries().count == 61)
        #expect(try await harness.store.records().count == 30_000)
    }

    @Test("запись 60 страниц по 500 записей в копию — время самой базы, без сети и JSON")
    func writingPages() async throws {
        let stores = try StoreHarness()
        let pages = (0..<60).map { page in
            SyncPage(
                epoch: "epoch-1",
                cursor: (page + 1) * 500,
                hasMore: page < 59,
                transactions: (0..<500).map { CopyFixtures.record("rec-\(page)-\($0)", seq: page * 500 + $0 + 1) },
                accounts: page == 0 ? [CopyFixtures.account(seq: 1)] : [],
                settings: CopyFixtures.settings,
                usdRate: CopyFixtures.usdRate
            )
        }

        let clock = ContinuousClock()
        let started = clock.now
        for page in pages {
            try await stores.store.apply(page, owner: CopyFixtures.owner, generation: 0, at: Date())
        }
        print("#659 60 pages of 500 records written into the copy: \(started.duration(to: clock.now))")

        #expect(try await stores.store.records().count == 30_000)
    }

    @Test("обрыв посреди многостраничного синка — записанное остаётся, экраны просыпаются один раз")
    func interruptedWakesOnce() async throws {
        let harness = try SyncHarness(pageLimit: 2)
        await harness.seedServer()
        await harness.server.failAfter(2, with: .failure(.notConnectedToInternet))
        let wakes = await Wakes(harness.store)

        #expect(await harness.sync.sync() == .failed(.later(.offline)))

        #expect(try await harness.store.meta().cursor == 4)
        #expect(await wakes.settled(at: 1))
    }

    @Test("синк без новостей — экраны не будятся: страница несёт те же настройки, курс и checks")
    func nothingNewWakesNone() async throws {
        let harness = try SyncHarness(pageLimit: 10)
        await harness.seedServer()
        #expect(await harness.sync.sync() == .synced)
        let wakes = await Wakes(harness.store)

        harness.clock.advance(by: CopySync.minimumInterval)
        #expect(await harness.sync.sync() == .synced)

        #expect(await wakes.settled(at: 0))
        // The copy is still the synced one: the check of the sums runs after it
        #expect(try await harness.store.asSynced() != nil)
        #expect(try await harness.store.meta().syncedAt == harness.clock.now)
    }

    @Test("синк с одной новой записью — один раз")
    func oneChangeWakesOnce() async throws {
        let harness = try SyncHarness(pageLimit: 10)
        await harness.seedServer()
        #expect(await harness.sync.sync() == .synced)
        let wakes = await Wakes(harness.store)

        await harness.server.put(CopyFixtures.record("rec-9", seq: 0))
        harness.clock.advance(by: CopySync.minimumInterval)
        #expect(await harness.sync.sync() == .synced)

        #expect(await wakes.settled(at: 1))
        #expect(try await harness.store.record("rec-9") != nil)
    }
}
