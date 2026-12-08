import Foundation
import Testing
@testable import Kapelka

/// «Записи» and Home without lags (#658, `ios/UX.md` «Без лагов»): on a history of 30 000 records the search, the list
/// and Home's summary are worked out off the main thread, once per change of the copy. The times go to
/// `658-timings.txt` in the simulator's temporary folder and to the log — for the PR, not for the verdict: the verdict
/// is where the work runs and how often.
@MainActor
@Suite("Записи и главная без лагов (#658)")
struct RecordsPerformanceTests {
    /// Long enough for any setter that only starts a task; far below a search over the whole history on main (the
    /// letter took 450–620 ms on the simulator before #658).
    private static let mainBudgetMs = 50.0

    private static func seededLarge() async throws -> (OfflineHarness, [CopyRecord]) {
        let harness = try OfflineHarness()
        let records = LargeHistory.records()
        try await harness.store.apply(
            LargeHistory.page(records), owner: CopyFixtures.owner, generation: harness.store.generation, at: Date()
        )
        return (harness, records)
    }

    @Test("30 000 записей: поиск, список и сводка главной — вне main, по разу на изменение")
    func largeHistory() async throws {
        let (harness, records) = try await Self.seededLarge()
        let probe = OffMainProbe()
        let list = RecordsList(copy: harness.copy, wait: { _ in }, probe: probe)

        let reload = await Stopwatch.ms { await list.reload() }
        let shown = records.filter { $0.deletedAt == nil }
        #expect(list.days.flatMap(\.rows).count == shown.count)
        #expect(list.builds == 1)

        // Typing: the main thread only starts the search
        let typed = Stopwatch.ms { list.query.text = "т" }
        let typedMore = Stopwatch.ms { list.query.text = "такси" }
        let search = await Stopwatch.ms { await list.searchSettled() }
        let expected = shown.filter { $0.description.lowercased().contains("такси") }.count
        #expect(list.days.flatMap(\.rows).count == expected)
        #expect(list.summary?.hasPrefix(WrittenText.records(expected)) == true)

        let chip = Stopwatch.ms { list.query.accountId = "acc-cash" }
        let chipSearch = await Stopwatch.ms { await list.searchSettled() }
        let reset = Stopwatch.ms { list.resetQuery() }
        #expect(list.days.flatMap(\.rows).count == shown.count)

        // The same copy again: not read, not built
        let unchanged = await Stopwatch.ms { await list.reload() }
        #expect(list.builds == 1)

        let home = HomeModel(copy: harness.copy, memory: MemoryBalanceCheck(), probe: probe)
        let homeFirst = await Stopwatch.ms { await home.reload() }
        let homeAgain = await Stopwatch.ms { await home.reload() }
        #expect(home.builds == 1)
        guard case let .ready(summary) = home.state else {
            Issue.record("главная не прочиталась: \(home.state)")
            return
        }
        #expect(summary.days.flatMap(\.rows).map(\.id) == ["rec-1", "rec-2", "rec-3", "rec-4", "rec-5"])
        // «Проверить» (#657): every record with «?» of the whole history, counted with the summary
        #expect(summary.review.count == records.filter { $0.needsReview && $0.deletedAt == nil }.count)

        #expect(probe.onMain == 0)
        #expect(probe.runs >= 4)
        for (what, ms) in [("буква", typed), ("слово", typedMore), ("чип", chip), ("сброс", reset)] {
            #expect(ms < Self.mainBudgetMs, "\(what) занял main на \(ms) мс")
        }

        var input = HomeInput()
        input.accounts = LargeHistory.accounts
        input.records = records
        input.categories = LargeHistory.categories
        input.usdRate = CopyFixtures.usdRate
        let summaryOnly = Stopwatch.ms { _ = HomeSummary.make(input, now: Date()) }
        let reviewOnly = Stopwatch.ms {
            _ = HomeReview.make(
                records, categories: LargeHistory.categories, accounts: LargeHistory.accounts,
                seen: ReviewSeen(owner: "", since: 0, ids: []), now: Date(), calendar: HomeSummary.tashkent
            )
        }
        let history = await harness.copy.history()
        let index = Stopwatch.ms { _ = RecordsIndex.build(history, now: Date(), calendar: .current) }
        let built = RecordsIndex.build(history, now: Date(), calendar: .current)
        let filter = Stopwatch.ms {
            _ = built.found(RecordsFilter(RecordsQuery(text: "такси")), now: Date(), calendar: .current)
        }
        let report = """
            #658 timings, ms (30 000 records): reload+build=\(Int(reload)) main:letter=\(fmt(typed)) \
            main:word=\(fmt(typedMore)) search=\(Int(search)) main:chip=\(fmt(chip)) chipSearch=\(Int(chipSearch)) \
            main:reset=\(fmt(reset)) unchangedReload=\(fmt(unchanged)) homeFirst=\(Int(homeFirst)) \
            homeAgain=\(fmt(homeAgain)) index=\(Int(index)) filter=\(Int(filter)) HomeSummary.make=\(Int(summaryOnly)) \
            HomeReview.make=\(Int(reviewOnly))
            """
        print(report)
        try? report.write(toFile: NSTemporaryDirectory() + "658-timings.txt", atomically: true, encoding: .utf8)
    }

    private func fmt(_ ms: Double) -> String {
        String(format: "%.2f", ms)
    }

    @Test("набор ждёт 200 мс, чип и сброс — нет; пробел ничего не ищет")
    func typingWaits() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded([
            CopyFixtures.record("rec-1", seq: 0, description: "такси"),
            CopyFixtures.record("rec-2", seq: 0, description: "кофе"),
        ])
        let waits = Waits()
        let list = harness.makeList(wait: { await waits.add($0) })
        await list.reload()

        list.query.text = "такси"
        await list.searchSettled()
        #expect(list.titles == ["такси"])
        #expect(await waits.all == [RecordsList.searchDelay])

        list.query.text = "такси "
        await list.searchSettled()
        #expect(list.searches == 1)

        list.query.accountId = CopyFixtures.card
        await list.searchSettled()
        #expect(await waits.all == [RecordsList.searchDelay])
        #expect(list.searches == 2)

        list.resetQuery()
        #expect(list.titles == ["кофе", "такси"])
        #expect(list.searches == 2)
    }

    @Test("вторая буква до конца первой: на экране только последний поиск")
    func newestSearchWins() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded([
            CopyFixtures.record("rec-1", seq: 0, description: "такси"),
            CopyFixtures.record("rec-2", seq: 0, description: "кофе"),
        ])
        let gate = WaitGate()
        let list = harness.makeList(wait: { _ in await gate.pass() })
        await list.reload()

        list.query.text = "такси"
        list.query.text = "кофе"
        await gate.open()
        await list.searchSettled()

        #expect(list.titles == ["кофе"])
        #expect(list.searches == 1)
    }

    @Test("обновление без новостей — ни одной пересборки; с новой записью — одна")
    func refreshBuildsOnce() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        let list = harness.makeList()
        await list.reload()
        #expect(list.builds == 1)

        await list.refresh(pulled: true)
        #expect(list.builds == 1)

        await harness.server.put(CopyFixtures.record("rec-2", seq: 0, description: "хлеб", date: "2026-12-02"))
        await list.refresh(pulled: true)
        #expect(list.builds == 2)
        #expect(list.titles == ["хлеб", "кофе"])
    }

    @Test("удаление и правка из карточки — одна пересборка, хоть очередь и зовёт ещё раз")
    func editsBuildOnce() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded([
            CopyFixtures.record("rec-1", seq: 0),
            CopyFixtures.record("rec-2", seq: 0, description: "такси"),
        ])
        let list = harness.makeList()
        await list.reload()
        #expect(list.builds == 1)

        // As `AppModel` does: the queue's change reads the history too, while the delete reads it
        async let deleted: Void = list.delete("rec-2")
        await list.queueChanged()
        await deleted
        await list.queueChanged()
        #expect(list.titles == ["кофе"])
        #expect(list.builds == 2)

        try await list.update("rec-1", [.amountMinor: .int(3_000_000)])
        await list.queueChanged()
        #expect(list.days.first?.rows.first?.line.amount == "\u{2212}30\u{00A0}000\u{00A0}сум")
        #expect(list.builds == 3)
    }

    @Test("главная: тот же вид копии — без пересчёта; правка в очереди — один пересчёт")
    func homeCountsOnChange() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        let home = HomeModel(copy: harness.copy, memory: MemoryBalanceCheck())
        await home.reload()
        await home.reload()
        #expect(home.builds == 1)

        try await harness.copy.edit("rec-1", [.amountMinor: .int(3_000_000)])
        await home.queueChanged(await harness.queue.state())
        await home.reload()
        #expect(home.builds == 2)
    }

    // MARK: The moment of a synchronisation and midnight (PR #667 review)

    /// Tashkent: the harness's clock starts at 14:32 on 2026-10-29 there.
    private static var tashkent: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = MonthRange.serverZone
        return calendar
    }

    @Test("синк без новостей через 10 минут — «Обновлено» с новым временем, список не пересобран")
    func syncWithoutNewsMovesTheCaption() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded([CopyFixtures.record("rec-1", seq: 0, date: "2026-10-29")])
        let clock = harness.queues.clock
        let list = harness.makeList(calendar: Self.tashkent)
        await list.reload()
        #expect(list.status == .updated(clock.now))

        clock.advance(by: 600)
        await list.refresh(pulled: true)

        #expect(list.status == .updated(clock.now))
        #expect(list.builds == 1)
    }

    @Test("полночь: «Сегодня» в «Записях» становится «Вчера» — без изменений копии и после синка без новостей")
    func midnightInRecords() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded([CopyFixtures.record("rec-1", seq: 0, date: "2026-10-29")])
        let clock = harness.queues.clock
        let list = harness.makeList(calendar: Self.tashkent)
        await list.reload()
        #expect(list.days.first?.title == "Сегодня, 29 октября")

        // 14:32 → 00:32 the next day; the copy is as it was
        clock.advance(by: 10 * 3600)
        await list.reload()
        #expect(list.days.first?.title == "Вчера, 29 октября")
        #expect(list.builds == 2)

        // Another midnight, now with a synchronisation that brings nothing but its moment
        clock.advance(by: 24 * 3600)
        await list.refresh(pulled: true)
        #expect(list.days.first?.title == "Четверг, 29 октября")
        #expect(list.builds == 3)
    }

    @Test("полночь: «Сегодня» на главной становится «Вчера»")
    func midnightOnHome() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded([CopyFixtures.record("rec-1", seq: 0, date: "2026-10-29")])
        let clock = harness.queues.clock
        let home = HomeModel(copy: harness.copy, memory: MemoryBalanceCheck(), now: { clock.now })
        await home.reload()
        guard case let .ready(before) = home.state else {
            Issue.record("главная не прочиталась: \(home.state)")
            return
        }
        // The day as «Записи» names it (#888)
        #expect(before.days.map(\.title) == ["Сегодня, 29 октября"])

        clock.advance(by: 10 * 3600)
        await home.reload()
        guard case let .ready(after) = home.state else {
            Issue.record("главная не прочиталась: \(home.state)")
            return
        }
        #expect(after.days.map(\.title) == ["Вчера, 29 октября"])
        #expect(home.builds == 2)
    }

    @Test("последние пять — самые новые, даже когда правка в очереди сдвинула день записи")
    func newestFive() {
        let records = Array((1...8).map { CopyFixtures.record("r\($0)", seq: 0, date: "2026-11-0\($0)") }.reversed())
            + [CopyFixtures.record("moved", seq: 0, date: "2026-11-30"), CopyFixtures.record("gone", seq: 0, date: "2026-12-01", deletedAt: "x")]
        #expect(HomeSummary.newest(Array(records)).map(\.id) == ["moved", "r8", "r7", "r6", "r5"])
    }

    @Test("ключ поиска без регулярных выражений — как прежде: регистр, «ё», пробелы")
    func searchKey() {
        #expect(RecordsSearch.key("  Ёлки\u{00A0}\u{00A0}ТАКСИ\n домой ") == "елки такси домой")
        #expect(RecordsSearch.key("") == "")
        let record = Record(
            id: "r", date: "2026-12-01", type: .expense, amountMinor: 2_450_000, currency: "UZS", categoryId: nil,
            category: "Транспорт", categoryColor: nil, accountId: nil, description: "Такси", merchant: "Yandex Go",
            needsReview: false, source: nil, createdAt: nil, clientId: nil
        )
        #expect(RecordsSearch("yandex транспорт наличные")?.matches(record, accountName: "Наличные") == true)
        #expect(RecordsSearch("такси наличные")?.matches(record, accountName: nil) == false)
        #expect(RecordsSearch("24 5")?.matches(record, accountName: nil) == true)
    }
}

/// The durations a list waited for.
private actor Waits {
    private(set) var all: [Duration] = []

    func add(_ duration: Duration) {
        all.append(duration)
    }
}

/// Holds every wait until opened.
private actor WaitGate {
    private var isOpen = false
    private var waiting: [CheckedContinuation<Void, Never>] = []

    func pass() async {
        guard !isOpen else { return }
        await withCheckedContinuation { waiting.append($0) }
    }

    func open() {
        isOpen = true
        waiting.forEach { $0.resume() }
        waiting = []
    }
}
