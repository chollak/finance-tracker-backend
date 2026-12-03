import Foundation
import Testing
@testable import Kapelka

/// The check of the copy's sums against `checks` after a synchronisation (#482, `ios-offline-sync.md`, раздел 5):
/// matched — nothing; not — one full load; not again — the server's numbers and «Остаток не сошёлся» in the journal,
/// a load for it not more often than once a day; the month of the check is the one of `checks`.
@Suite("Сверка с числами сервера")
struct BalanceCheckTests {
    /// The seeded copy: «Карта» from 0 with one expense of 25 000 сум on 2026-12-01.
    private static let card = CopyFixtures.card

    private static func checks(
        cursor: Int = 10,
        balance: Int = -2_500_000,
        total: Int? = nil,
        month: (from: String, to: String) = ("2026-12-01", "2026-12-31"),
        expense: Int = 2_500_000
    ) -> JSONValue {
        .object([
            "cursor": .number(Double(cursor)),
            "accounts": .array([.object(["id": .string(card), "balanceMinor": .number(Double(balance))])]),
            "totalMinor": .number(Double(total ?? balance)),
            "month": .object([
                "from": .string(month.from), "to": .string(month.to), "incomeMinor": .number(0),
                "expenseMinor": .number(Double(expense)), "needsReviewCount": .number(0),
            ]),
        ])
    }

    private final class Harness: Sendable {
        let storeHarness: StoreHarness
        let journal: JournalHarness
        let memory = MemoryBalanceCheck()
        let reloads = CallCount()
        let clock = TestClock()

        init() throws {
            storeHarness = try StoreHarness()
            journal = try JournalHarness()
        }

        var store: LocalStore { storeHarness.store }

        /// The copy as after a synchronisation whose last page brought these checks.
        func seed(checks: JSONValue) async throws {
            try await storeHarness.seeded()
            try await store.apply(SyncPage(epoch: "epoch-1", cursor: 10, checks: checks), owner: CopyFixtures.owner,
                                  generation: store.generation, at: Date())
        }

        /// `reload` is what the full load brings: the copy's checks after it.
        func reconciler(reload: JSONValue? = nil) -> BalanceReconciler {
            let store = store
            let reloads = reloads
            let clock = clock
            return BalanceReconciler(
                store: store,
                resync: {
                    reloads.add()
                    if let reload {
                        try? await store.apply(SyncPage(epoch: "epoch-1", cursor: 11, checks: reload),
                                               owner: CopyFixtures.owner, generation: store.generation, at: Date())
                    }
                    return .synced
                },
                journal: journal.makeJournal(),
                memory: memory,
                now: { clock.now }
            )
        }

        func runs() async -> [JournalRun] {
            await journal.makeJournal().runs()
        }
    }

    @Test("совпало — ничего: ни загрузки, ни строки журнала")
    func matched() async throws {
        let harness = try Harness()
        try await harness.seed(checks: Self.checks())

        let outcome = await harness.reconciler().check()

        #expect(outcome == .matched)
        #expect(harness.reloads.value == 0)
        #expect(await harness.runs().isEmpty)
        #expect(harness.memory.serverNumbers() == nil)
    }

    @Test("не совпало — одна полная загрузка; после неё сошлось — ничего больше")
    func reloadFixes() async throws {
        let harness = try Harness()
        try await harness.seed(checks: Self.checks(balance: -2_000_000))

        let outcome = await harness.reconciler(reload: Self.checks(cursor: 11)).check()

        #expect(outcome == .reloaded)
        #expect(harness.reloads.value == 1)
        #expect(await harness.runs().isEmpty)
        #expect(harness.memory.serverNumbers() == nil)
    }

    @Test("снова не совпало — числа сервера и «Остаток не сошёлся» с id счёта и разницей")
    func stillDifferent() async throws {
        let harness = try Harness()
        try await harness.seed(checks: Self.checks(balance: -2_000_000))

        let outcome = await harness.reconciler(reload: Self.checks(cursor: 11, balance: -2_000_000)).check()

        #expect(outcome == .serverNumbers)
        #expect(harness.reloads.value == 1)
        #expect(harness.memory.serverNumbers() == ServerNumbers(owner: CopyFixtures.owner, cursor: 11))
        let runs = await harness.runs()
        #expect(runs.count == 1)
        let run = try #require(runs.first)
        #expect(run.command == .balanceCheck)
        guard case let .failed(_, message) = run.outcome else {
            Issue.record("сверка не записана как ошибка: \(run.outcome)")
            return
        }
        #expect(message.hasPrefix("Остаток не сошёлся"))
        let steps = run.texts.joined(separator: "\n")
        #expect(steps.contains(Self.card))
        #expect(steps.contains("разница −5\u{00A0}000\u{00A0}сум"))
    }

    @Test("копия без владельца не сверяется: числа сервера не к кому привязать (#537)")
    func copyWithoutOwner() async throws {
        let harness = try Harness()
        try await harness.seed(checks: Self.checks(balance: -2_000_000))
        try SQLiteConnection(fileURL: harness.store.fileURL).execute("UPDATE meta SET owner = NULL WHERE id = 1")

        let outcome = await harness.reconciler(reload: Self.checks(cursor: 11, balance: -2_000_000)).check()

        #expect(outcome == .noChecks)
        #expect(harness.reloads.value == 0)
        #expect(await harness.runs().isEmpty)
        #expect(harness.memory.serverNumbers() == nil)
    }

    @Test("загрузка из-за расхождения — не чаще раза в сутки, строка журнала — тоже")
    func oncePerDay() async throws {
        let harness = try Harness()
        try await harness.seed(checks: Self.checks(balance: -2_000_000))
        let different = Self.checks(cursor: 11, balance: -2_000_000)
        _ = await harness.reconciler(reload: different).check()

        harness.clock.advance(by: 23 * 3600)
        let soon = await harness.reconciler(reload: different).check()

        #expect(soon == .serverNumbers)
        #expect(harness.reloads.value == 1)
        #expect(await harness.runs().count == 1)

        harness.clock.advance(by: 2 * 3600)
        let nextDay = await harness.reconciler(reload: different).check()

        #expect(nextDay == .serverNumbers)
        #expect(harness.reloads.value == 2)
        #expect(await harness.runs().count == 2)
    }

    @Test("сошлось позже — числа сервера больше не показываются")
    func matchesLater() async throws {
        let harness = try Harness()
        try await harness.seed(checks: Self.checks(balance: -2_000_000))
        _ = await harness.reconciler(reload: Self.checks(cursor: 11, balance: -2_000_000)).check()
        try await harness.store.apply(SyncPage(epoch: "epoch-1", cursor: 12, checks: Self.checks(cursor: 12)),
                                      owner: CopyFixtures.owner, generation: harness.store.generation, at: Date())

        let outcome = await harness.reconciler().check()

        #expect(outcome == .matched)
        #expect(harness.memory.serverNumbers() == nil)
    }

    @Test("месяц сверки — из checks, а не из часов телефона")
    func monthOfChecks() async throws {
        let harness = try Harness()
        // Запись — в декабре; сервер сверял ноябрь, а на телефоне уже март
        try await harness.seed(checks: Self.checks(month: ("2026-11-01", "2026-11-30"), expense: 0))
        harness.clock.advance(by: 100 * 86400)

        let outcome = await harness.reconciler().check()

        #expect(outcome == .matched)
        #expect(harness.reloads.value == 0)
    }

    @Test("сверка идёт после каждой синхронизации, но не после полной загрузки, которую она попросила")
    func runsAfterSync() async throws {
        let checks = CallCount()
        let harness = try SyncHarness(synced: { checks.add() })
        await harness.seedServer()

        #expect(await harness.sync.sync(.pull) == .synced)
        await harness.sync.checked()
        #expect(checks.value == 1)
        #expect(await harness.sync.resync() == .synced)
        await harness.sync.checked()
        #expect(checks.value == 1)
    }

    @Test("«потянуть вниз» не ждёт сверку и её загрузку: синхронизация кончается, сверка идёт в фоне")
    func syncDoesNotWaitForCheck() async throws {
        let gate = Gate()
        let harness = try SyncHarness(synced: { try? await gate.wait() })
        await harness.seedServer()

        let started = ContinuousClock.now
        #expect(await harness.sync.sync(.pull) == .synced)
        #expect(ContinuousClock.now - started < .seconds(5))
        #expect(await harness.sync.isSyncing == false)
        gate.open()
        await harness.sync.checked()
    }

    @Test("загрузка, которую просит сверка, не подменяется идущей синхронизацией: ждёт её и грузит всё с 0")
    func fullLoadAfterRunningSync() async throws {
        let harness = try SyncHarness(pageLimit: 10)
        await harness.seedServer()
        #expect(await harness.sync.sync(.pull) == .synced)
        let gate = Gate()
        await harness.server.failAfter(0, with: .held(gate, .failure(.timedOut)))

        let pulling = Task { await harness.sync.sync(.pull) }
        #expect(await eventually { await harness.server.queries().count == 2 })
        let reloading = Task { await harness.sync.resync() }
        #expect(await eventually { await harness.sync.joined == 1 })
        gate.open()

        _ = await pulling.value
        #expect(await reloading.value == .synced)
        #expect(await harness.server.queries().map { $0["since"] } == ["0", "5", "0"])
    }

    @Test("копия изменилась после страницы — сверки нет до следующей синхронизации: ни загрузки, ни строки журнала",
          arguments: CopyWrite.allCases)
    func copyChangedAfterPage(_ write: CopyWrite) async throws {
        let harness = try Harness()
        try await harness.seed(checks: Self.checks())
        try await write.apply(to: harness.store)

        let outcome = await harness.reconciler().check()

        #expect(outcome == .copyChanged)
        #expect(harness.reloads.value == 0)
        #expect(await harness.runs().isEmpty)
        #expect(harness.memory.serverNumbers() == nil)

        // The next synchronisation brings the row with checks that count it: they match
        try await harness.store.apply(
            SyncPage(epoch: "epoch-1", cursor: 11, checks: Self.checks(cursor: 11, balance: write.balance, expense: -write.balance)),
            owner: CopyFixtures.owner, generation: harness.store.generation, at: Date()
        )
        #expect(await harness.reconciler().check() == .matched)
        #expect(harness.reloads.value == 0)
    }

    @Test("числа сервера — на главной сразу: сверка будит тех, кто смотрит копию, хотя копия не менялась")
    func serverNumbersAnnounced() async throws {
        let harness = try Harness()
        try await harness.seed(checks: Self.checks(balance: -2_000_000))
        harness.memory.setLastReload(harness.clock.now)
        let woken = CallCount()
        let changes = await harness.store.changes()
        let watching = Task {
            for await _ in changes {
                woken.add()
            }
        }
        defer { watching.cancel() }

        #expect(await harness.reconciler().check() == .serverNumbers)

        #expect(harness.memory.serverNumbers() == ServerNumbers(owner: CopyFixtures.owner, cursor: 10))
        #expect(await eventually { woken.value > 0 })
    }

    @Test("момент с любым поясом ISO 8601 — та же секунда, что в UTC; без пояса — UTC", arguments: [
        "2026-12-01T09:00:00Z", "2026-12-01T09:00:00.000Z", "2026-12-01T04:00:00-05:00", "2026-12-01T14:00:00+05:00",
        "2026-12-01T04:00:00.250-05:00", "2026-12-01 09:00:00", "2026-12-01T09:00:00",
    ])
    func momentWithAnyZone(_ text: String) {
        #expect(ServerMoment.second(text) == 1_796_115_600)
    }

    /// A row written into the copy past the synchronisation (`OfflineCopy.hooks`): its page has not come yet.
    enum CopyWrite: String, CaseIterable, Sendable, CustomTestStringConvertible {
        case captured, answer, deleted

        var testDescription: String { rawValue }

        /// «Карта» after the write.
        var balance: Int {
            switch self {
            case .captured: -5_000_000
            case .answer: -3_000_000
            case .deleted: 0
            }
        }

        func apply(to store: LocalStore) async throws {
            switch self {
            case .captured: try await store.putCaptured([CopyFixtures.record("rec-2", seq: 0)])
            case .answer: try await store.putAnswer(CopyFixtures.record("rec-1", seq: 0, amountMinor: 3_000_000))
            case .deleted: try await store.markDeleted("rec-1", at: "2026-12-02T10:00:00.000Z")
            }
        }
    }

    @Test("нет checks — нечего сверять")
    func noChecks() async throws {
        let harness = try Harness()
        try await harness.storeHarness.seeded()

        #expect(await harness.reconciler().check() == .noChecks)
        #expect(harness.reloads.value == 0)
    }

    @Test("загрузка не удалась — свои числа, следующая попытка — со следующей синхронизацией")
    func reloadFailed() async throws {
        let harness = try Harness()
        try await harness.seed(checks: Self.checks(balance: -2_000_000))
        let reloads = harness.reloads
        let failing = BalanceReconciler(
            store: harness.store,
            resync: {
                reloads.add()
                return .failed(.later(.offline))
            },
            journal: harness.journal.makeJournal(),
            memory: harness.memory,
            now: { harness.clock.now }
        )

        #expect(await failing.check() == .different)
        #expect(await harness.reconciler(reload: Self.checks(cursor: 11)).check() == .reloaded)
        #expect(reloads.value == 2)
        #expect(await harness.runs().isEmpty)
    }

    /// The server's checks for the seeded server (`SyncHarness.seedServer` without the records): «Карта» from 0 with
    /// one expense of 25 000 сум, counted by the server as 20 000.
    private static var differentChecks: [String: Any] { [
        "accounts": [["id": card, "balanceMinor": -2_000_000]],
        "totalMinor": -2_000_000,
        "month": [
            "from": "2026-12-01", "to": "2026-12-31", "incomeMinor": 0, "expenseMinor": 2_500_000,
            "needsReviewCount": 0,
        ],
    ] }

    @Test("полная загрузка, которую попросила сверка, сверяется сразу: числа сервера и «Остаток не сошёлся» (#521)")
    func checkedAfterFullLoad() async throws {
        let journal = try JournalHarness()
        let memory = MemoryBalanceCheck()
        let outcomes = Outcomes()
        let reconciler = Later<BalanceReconciler>()
        let harness = try SyncHarness(pageLimit: 10, synced: {
            guard let check = reconciler.value else { return }
            outcomes.add(await check.check())
        })
        let sync = harness.sync
        let clock = harness.clock
        reconciler.set(BalanceReconciler(
            store: harness.store,
            resync: { await sync.resync() },
            journal: journal.makeJournal(),
            memory: memory,
            now: { clock.now }
        ))
        await harness.server.putAccount()
        await harness.server.putCategory(CopyFixtures.food, name: "Продукты")
        await harness.server.put(CopyFixtures.record("rec-1", seq: 0))
        await harness.server.checkWith(Self.differentChecks)

        #expect(await sync.sync(.pull) == .synced)
        await sync.checked()

        #expect(await harness.server.queries().map { $0["since"] } == ["0", "0"])
        #expect(outcomes.value == [.serverNumbers])
        #expect(memory.serverNumbers() == ServerNumbers(owner: CopyFixtures.owner, cursor: 3))
        let runs = await journal.makeJournal().runs()
        #expect(runs.map(\.command) == [.balanceCheck])
    }

    @Test("фраза легла в копию, пока шла последняя страница, — эта страница копию не сверяет (#521)")
    func capturedWhileLastPageCame() async throws {
        let harness = try SyncHarness(pageLimit: 10)
        await harness.seedServer()
        #expect(await harness.sync.sync(.pull) == .synced)
        #expect(try await harness.store.asSynced() != nil)
        await harness.server.put(CopyFixtures.record("rec-4", seq: 0))
        let gate = Gate()
        await harness.server.holdNext(at: gate)

        // The server took its snapshot; the phrase's record comes into the copy before the page does
        let pulling = Task { await harness.sync.sync(.pull) }
        #expect(await eventually { await harness.server.requests.count == 2 })
        try await harness.store.putCaptured([CopyFixtures.record("rec-5", seq: 0)])
        gate.open()

        #expect(await pulling.value == .synced)
        #expect(try await harness.store.asSynced() == nil)

        // The next synchronisation brings that record with checks that count it
        await harness.server.put(CopyFixtures.record("rec-5", seq: 0))
        #expect(await harness.sync.sync(.pull) == .synced)
        #expect(try await harness.store.asSynced() != nil)
    }
}

/// What the checks found, in order.
final class Outcomes: @unchecked Sendable {
    private let lock = NSLock()
    private var found: [BalanceCheckOutcome] = []
    var value: [BalanceCheckOutcome] { lock.withLock { found } }
    func add(_ outcome: BalanceCheckOutcome) { lock.withLock { found.append(outcome) } }
}

/// What the check keeps, in memory.
final class MemoryBalanceCheck: BalanceCheckMemory, @unchecked Sendable {
    private let lock = NSLock()
    private var reload: Date?
    private var numbers: ServerNumbers?

    init(serverNumbers: ServerNumbers? = nil) {
        numbers = serverNumbers
    }

    func lastReload() -> Date? { lock.withLock { reload } }
    func setLastReload(_ moment: Date) { lock.withLock { reload = moment } }
    func serverNumbers() -> ServerNumbers? { lock.withLock { numbers } }
    func setServerNumbers(_ numbers: ServerNumbers?) { lock.withLock { self.numbers = numbers } }
}

/// The check's memory in the app's defaults (#528): the server numbers go with the account they were counted for, and
/// a cursor kept before that (`balanceCheck.serverCursor`, #521) belongs to no account.
@Suite("Память сверки в UserDefaults", .serialized)
final class DefaultsBalanceCheckMemoryTests {
    private let suite = "kapelka.tests.balance-check"

    init() {
        UserDefaults.standard.removePersistentDomain(forName: suite)
    }

    deinit {
        UserDefaults.standard.removePersistentDomain(forName: suite)
    }

    private func memory() throws -> (DefaultsBalanceCheckMemory, UserDefaults) {
        let defaults = try #require(UserDefaults(suiteName: suite))
        return (DefaultsBalanceCheckMemory(defaults: defaults), defaults)
    }

    @Test("числа сервера — только для копии своего аккаунта; «нет» стирает их")
    func ownAccountOnly() throws {
        let (memory, _) = try memory()
        memory.setServerNumbers(ServerNumbers(owner: CopyFixtures.owner, cursor: 7))

        #expect(memory.serverNumbers() == ServerNumbers(owner: CopyFixtures.owner, cursor: 7))
        #expect(memory.serverCursor(of: CopyFixtures.owner) == 7)
        #expect(memory.serverCursor(of: CopyFixtures.otherOwner) == nil)
        #expect(memory.serverCursor(of: nil) == nil)

        memory.setServerNumbers(nil)
        #expect(memory.serverNumbers() == nil)
    }

    @Test("курсор, сохранённый до #528 без аккаунта, не действует и стирается, как только память создана (#537)")
    func cursorWithoutAccount() throws {
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.set(7, forKey: "balanceCheck.serverCursor")

        let memory = DefaultsBalanceCheckMemory(defaults: defaults)

        #expect(defaults.object(forKey: "balanceCheck.serverCursor") == nil)
        #expect(memory.serverNumbers() == nil)
        #expect(memory.serverCursor(of: CopyFixtures.owner) == nil)
    }
}
