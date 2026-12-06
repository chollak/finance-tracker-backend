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
        case ready(AnalyticsPage)
    }

    private static let logger = Logger(subsystem: "kapelka", category: "analytics")

    private(set) var state: State = .loading
    private(set) var span: AnalyticsSpan = .month
    private(set) var kind: Record.Kind = .expense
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
    @ObservationIgnored private var report: AnalyticsReport?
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

    /// The tiles of Home (#656): this kind, the current month.
    func open(_ kind: Record.Kind) async {
        self.kind = kind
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

    func show(kind: Record.Kind) async {
        guard kind != self.kind else { return }
        self.kind = kind
        await count()
    }

    /// The period before (−1) or after (+1), no further than the first record and today.
    func step(_ delta: Int) async {
        guard let frame = report?.frame, delta < 0 ? frame.canGoBack : frame.canGoForward else { return }
        let next = currentPeriod.shifted(delta)
        period = next.contains(today) ? nil : next
        await count()
    }

    /// One category of the period shown, ready to draw; `nil` — it is not among the rows.
    func category(_ key: String) async -> AnalyticsCategoryPage? {
        guard let book, let report else { return nil }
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
        let kind = kind
        let period = currentPeriod
        let today = today
        let counted = await OffMain.run(probe) {
            let report = AnalyticsReport.make(book, kind: kind, period: period, today: today)
            return (report, AnalyticsPage.make(report))
        }
        guard mine == choice else { return }
        pages += 1
        report = counted.0
        if state != .ready(counted.1) {
            state = .ready(counted.1)
        }
    }
}
