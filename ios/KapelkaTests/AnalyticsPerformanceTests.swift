import Foundation
import Testing
@testable import Kapelka

/// «Аналитика» without lags (#656, `ios/UX.md` «Без лагов»): on a history of 30 000 records the copy becomes a book once
/// per change of it, off the main thread; each week, month, year, kind and category is then counted off the main
/// thread too, and the main thread only starts the work. The times go to `656-timings.txt` in the simulator's temporary
/// folder and to the log — for the PR; the verdict is where the work runs, how often, and a ceiling far above them.
@MainActor
@Suite("Аналитика без лагов на 30 000 записей (#656)")
struct AnalyticsPerformanceTests {
    /// Long enough for a setter that only starts a task.
    private static let mainBudgetMs = 50.0
    /// A period counted from the book: a binary search and one pass over its records.
    private static let pageBudgetMs = 150.0

    @Test("книга — один раз на изменение копии; неделя, месяц, год, доходы и категория — вне main")
    func largeHistory() async throws {
        let harness = try OfflineHarness()
        let records = LargeHistory.records()
        try await harness.store.apply(
            LargeHistory.page(records), owner: CopyFixtures.owner, generation: harness.store.generation, at: Date()
        )
        let probe = OffMainProbe()
        let moment = try #require(ISO8601DateFormatter().date(from: "2026-12-04T07:00:00Z"))
        let analytics = AnalyticsModel(copy: harness.copy, now: { moment }, probe: probe)

        let first = await Stopwatch.ms { await analytics.reload() }
        let again = await Stopwatch.ms { await analytics.reload() }
        #expect(analytics.books == 1)
        guard case let .ready(page) = analytics.state, case .data = page.content else {
            Issue.record("декабрь не посчитался: \(analytics.state)")
            return
        }

        var steps: [(String, Double)] = []
        steps.append(("week", await Stopwatch.ms { await analytics.show(span: .week) }))
        steps.append(("year", await Stopwatch.ms { await analytics.show(span: .year) }))
        steps.append(("back", await Stopwatch.ms { await analytics.step(-1) }))
        steps.append(("month", await Stopwatch.ms { await analytics.show(span: .month) }))
        steps.append(("income", await Stopwatch.ms { await analytics.show(kind: .income) }))
        steps.append(("expense", await Stopwatch.ms { await analytics.show(kind: .expense) }))
        let category = await Stopwatch.ms { _ = await analytics.category("cat-food") }
        #expect(analytics.books == 1)
        #expect(probe.onMain == 0)
        #expect(probe.runs >= 9)

        // The main thread's part of a change: starting the task
        let started = Stopwatch.ms {
            Task { await analytics.show(span: .year) }
        }
        #expect(started < Self.mainBudgetMs)

        // The pieces alone, for the PR
        let history = try await harness.copy.records()
        let categories = LargeHistory.categories
        let bookMs = Stopwatch.ms {
            _ = AnalyticsBook.make(records: history, categories: categories, accounts: LargeHistory.accounts, usdRate: CopyFixtures.usdRate)
        }
        let book = AnalyticsBook.make(records: history, categories: categories, accounts: LargeHistory.accounts, usdRate: CopyFixtures.usdRate)
        let today = DayNumber.today(at: moment)
        var reportMs: [(AnalyticsSpan, Double)] = []
        for span in AnalyticsSpan.allCases {
            reportMs.append((span, Stopwatch.ms {
                _ = AnalyticsPage.make(AnalyticsReport.make(book, kind: .expense, period: .containing(today - 40, span: span), today: today))
            }))
        }
        for (span, ms) in reportMs {
            #expect(ms < Self.pageBudgetMs, "\(span.rawValue): \(ms) мс")
        }

        let report = """
            #656 timings, ms (30 000 records): firstRead+book=\(Int(first)) unchangedReload=\(fmt(again)) \
            \(steps.map { "\($0.0)=\(fmt($0.1))" }.joined(separator: " ")) category=\(fmt(category)) \
            main:start=\(fmt(started)) AnalyticsBook.make=\(Int(bookMs)) \
            \(reportMs.map { "page.\($0.0.rawValue)=\(fmt($0.1))" }.joined(separator: " "))
            """
        print(report)
        try? report.write(toFile: NSTemporaryDirectory() + "656-timings.txt", atomically: true, encoding: .utf8)
    }

    private func fmt(_ ms: Double) -> String {
        String(format: "%.2f", ms)
    }
}
