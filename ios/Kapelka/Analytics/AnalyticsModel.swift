import Foundation
import Observation
import os

/// The tab «Аналитика» (#656): where the money went in a week, a month or a year, counted from the copy on the phone
/// with the waiting operations laid over it — no request of its own, so it works without a connection too.
///
/// Without lags (`ios/UX.md`): the copy is read and made into an `AnalyticsBook` off the main thread, once per change
/// of it; a period, a kind or a category is then counted off the main thread from the book alone — a binary search and
/// one pass over the period's records — and the screen gets the page ready to draw.
@MainActor
@Observable
final class AnalyticsModel {
    enum State: Equatable {
        /// Not read yet.
        case loading
        /// The server never answered `/api/sync`: nothing to count from yet.
        case noCopy
        case ready(AnalyticsOverview)
    }

    private static let logger = Logger(subsystem: "kapelka", category: "analytics")

    private(set) var state: State = .loading
    private(set) var span: AnalyticsSpan = .month
    /// The period shown; `nil` — the current one, whichever day it is.
    private(set) var period: AnalyticsPeriod?
    /// How many times the copy was made into a book, and pages counted (the tests count them).
    @ObservationIgnored private(set) var books = 0
    @ObservationIgnored private(set) var pages = 0

    private let copy: OfflineCopy
    private let now: @Sendable () -> Date
    @ObservationIgnored private let probe: OffMainProbe?
    @ObservationIgnored private var book: AnalyticsBook?
    @ObservationIgnored private var bookVersion: CopyVersion?
    /// The period's expenses and income: a category opens from its kind's.
    @ObservationIgnored private var reports: (expense: AnalyticsReport, income: AnalyticsReport)?
    /// The reads run one after another; calls during one join it with one more pass after it.
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var readAgain = false
    /// The newest choice: a page counted for an older one is not shown.
    @ObservationIgnored private var choice = 0

    init(copy: OfflineCopy, now: @escaping @Sendable () -> Date = { Date() }, probe: OffMainProbe? = nil) {
        self.copy = copy
        self.now = now
        self.probe = probe
    }

    /// Reads the copy again whenever it changes, for as long as the tab shows.
    func watch() async {
        await reload()
        for await _ in await copy.changes() {
            await reload()
        }
    }

    /// «Потянуть вниз»: the operations go, then the copy comes up to the server.
    func refresh() async {
        await copy.refresh()
        await reload()
    }

    /// When it returns, a read that began after the call is on screen. The same version of the copy reads nothing.
    func reload() async {
        readAgain = true
        if let reading {
            return await reading.value
        }
        let run = Task {
            while readAgain {
                readAgain = false
                await readOnce()
            }
            reading = nil
        }
        reading = run
        await run.value
    }

    // MARK: - The choice

    /// The tiles of Home (#656): the current month — both kinds show on one page now (#933).
    func open() async {
        span = .month
        period = nil
        await count()
    }

    func show(span: AnalyticsSpan) async {
        guard span != self.span else { return }
        // The same moment in the new span: a week of March opens March, not the current month
        let shown = currentPeriod
        self.span = span
        period = shown.contains(today) ? nil : .containing(shown.from, span: span)
        await count()
    }

    /// A column of «По месяцам» (#933): that period.
    func show(period: AnalyticsPeriod) async {
        guard period != currentPeriod else { return }
        span = period.span
        self.period = period.contains(today) ? nil : period
        await count()
    }

    /// The period before (−1) or after (+1), no further than the first record and today.
    func step(_ delta: Int) async {
        guard let frame = reports?.expense.frame, delta < 0 ? frame.canGoBack : frame.canGoForward else { return }
        let next = currentPeriod.shifted(delta)
        period = next.contains(today) ? nil : next
        await count()
    }

    /// One category of the period shown, ready to draw; `nil` — it is not among the rows of its kind.
    func category(_ key: String, kind: Record.Kind = .expense) async -> AnalyticsCategoryPage? {
        guard let book, let reports else { return nil }
        let report = kind == .income ? reports.income : reports.expense
        return await OffMain.run(probe) { AnalyticsCategoryPage.make(book, report: report, key: key) }
    }

    // MARK: - Counting

    private var today: Int { DayNumber.today(at: now()) }

    private var currentPeriod: AnalyticsPeriod {
        period ?? .containing(today, span: span)
    }

    private func readOnce() async {
        do {
            let version = await copy.version()
            let store = copy.store
            guard try await store.meta().hasCopy else {
                book = nil
                bookVersion = nil
                state = .noCopy
                return
            }
            if version.rows != bookVersion {
                let records = try await copy.records()
                let categories = try await store.categories()
                let accounts = try await store.accounts()
                let usdRate = try await store.usdRate()
                book = await OffMain.run(probe) {
                    AnalyticsBook.make(records: records, categories: categories, accounts: accounts, usdRate: usdRate)
                }
                books += 1
                bookVersion = version.rows
            }
            await count()
        } catch {
            // Before the first unlock the copy cannot be opened: what is on screen stays
            Self.logger.error("Analytics not read: \(String(describing: error), privacy: .public)")
        }
    }

    /// The page of the choice now; a later choice made meanwhile wins.
    private func count() async {
        guard let book else { return }
        choice += 1
        let mine = choice
        let period = currentPeriod
        let today = today
        let counted = await OffMain.run(probe) {
            let expense = AnalyticsReport.make(book, kind: .expense, period: period, today: today)
            let income = AnalyticsReport.make(book, kind: .income, period: period, today: today)
            return (expense, income, AnalyticsOverview.make(book, expenses: expense, income: income))
        }
        guard mine == choice else { return }
        pages += 1
        reports = (counted.0, counted.1)
        if state != .ready(counted.2) {
            state = .ready(counted.2)
        }
    }
}
