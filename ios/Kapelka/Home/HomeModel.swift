import Foundation
import Observation
import os

/// The tab «Главная» (#482): the copy on the phone with the waiting operations laid over it, counted by the server's
/// formulas — no request of its own. It reads again on every change of the copy and of the queue's operations, so an
/// edit without a connection changes the balance at once.
///
/// Without lags (#658): the summary is counted off the main thread, and only when what it is counted from changed —
/// the copy's version, the queue, the server numbers shown, the day. Opening the tab again with nothing changed reads
/// nothing.
@MainActor
@Observable
final class HomeModel {
    enum State: Equatable {
        /// Not read yet.
        case loading
        /// The server never answered `/api/sync`: nothing to count from yet.
        case noCopy
        case ready(HomeSummary)
    }

    /// What the summary was counted from: the same again counts the same.
    private struct Source: Equatable {
        let version: CopyVersion
        let queued: Int
        let serverCursor: Int?
        /// Tashkent's day: the month and «Сегодня» move with it.
        let day: String
        /// What «Проверить» took away (#657).
        let seen: ReviewSeen
        /// «Это не регулярный», «Напоминать» (roadmap №2).
        let regular: RegularChoices
    }

    private static let logger = Logger(subsystem: "kapelka", category: "home")

    private(set) var state: State = .loading
    /// A pull is under way.
    private(set) var isRefreshing = false
    /// How many times the summary was counted (the tests count them).
    @ObservationIgnored private(set) var builds = 0

    private let copy: OfflineCopy
    private let memory: any BalanceCheckMemory
    private let reviewMemory: any ReviewMemory
    private let now: @Sendable () -> Date
    /// Reminders the day before each regular payment (roadmap №2); `nil` — none (the tests).
    private let reminders: (any RegularReminderCenter)?
    private let regularChoices: any RegularChoicesMemory
    /// The last «Проверить» of «Сверка по выписке» (#897): the weekly reminder waits a week after it.
    private let statementReviewed: @Sendable () -> Date?
    @ObservationIgnored private var reminded: [RegularReminder]?
    /// The reminders being planned, apart from the reads (#930): `UNUserNotificationCenter` does not answer while the
    /// system asks for notifications, and Home waited on it — no read after the first, the balance frozen until a restart.
    @ObservationIgnored private var reminding: Task<Void, Never>?
    /// The newest plan asked for while `reminding` runs: planned after it, the ones before it skipped.
    @ObservationIgnored private var nextReminders: (payments: [RegularPayment], now: Date)?
    @ObservationIgnored private let probe: OffMainProbe?
    @ObservationIgnored private var queued = 0
    @ObservationIgnored private var operations: [RecordOperation] = []
    @ObservationIgnored private var readyRecords: [Capture] = []
    @ObservationIgnored private var counted: Source?
    /// The reads run one after another; calls during one join it with one more pass after it.
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var readAgain = false
    /// Rows «Ок» took away a moment ago, kept off the screen until a read after it is there (#657).
    @ObservationIgnored private var confirming: Set<String> = []
    /// The last state read, before `confirming` is left out of it.
    @ObservationIgnored private var read: State = .loading

    init(
        copy: OfflineCopy,
        memory: any BalanceCheckMemory,
        review: any ReviewMemory = KeptReviewMemory(),
        now: @escaping @Sendable () -> Date = { Date() },
        probe: OffMainProbe? = nil,
        reminders: (any RegularReminderCenter)? = nil,
        regularChoices: any RegularChoicesMemory = KeptRegularChoices(),
        statementReviewed: @escaping @Sendable () -> Date? = { nil }
    ) {
        self.reminders = reminders
        self.statementReviewed = statementReviewed
        self.regularChoices = regularChoices
        self.copy = copy
        self.memory = memory
        reviewMemory = review
        self.now = now
        self.probe = probe
    }

    /// Reads the copy again whenever it changes, for as long as the screen shows Home.
    func watch() async {
        await reload()
        for await _ in await copy.changes() {
            await reload()
        }
    }

    /// The queue changed: its phrases waiting, and its operations — laid over the copy.
    func queueChanged(_ state: QueueState) async {
        let pending = QueueStatus.awaitingAmounts(state)
        // A ready record (#655) changes the copy's version (`CopyVersion.readyRecords`): read again for it too
        let ready = ReadyRecordsOverlay.waiting(state.captures)
        guard pending != queued || state.operations != operations || ready != readyRecords else { return }
        readyRecords = ready
        queued = pending
        operations = state.operations
        await reload()
    }

    /// «Потянуть вниз»: the operations go, then the copy comes up to the server.
    func refresh() async {
        isRefreshing = true
        defer { isRefreshing = false }
        await copy.refresh()
        await reload()
    }

    /// «Ок» of «Проверить» (#657): the row goes at once, `confirm` takes «?» off or marks the payment looked at, and
    /// the read after it shows the copy as it is — the row back, should the edit not have gone.
    func confirmReview(_ id: String, by confirm: @MainActor (String) async -> Void) async {
        confirming.insert(id)
        show(read)
        await confirm(id)
        counted = nil
        await reload()
        confirming.remove(id)
        show(read)
    }

    /// When it returns, a read that began after the call is on screen.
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

    private func readOnce() async {
        do {
            let store = copy.store
            let version = await copy.version()
            let meta = try await store.meta()
            guard meta.hasCopy else {
                counted = nil
                show(.noCopy)
                return
            }
            let now = now()
            // Only those the check found for this account's copy (#528)
            let source = Source(
                version: version.rows, queued: queued, serverCursor: memory.serverCursor(of: meta.owner),
                day: Self.day(of: now), seen: reviewMemory.seen(owner: meta.owner ?? "", now: now),
                regular: regularChoices.read()
            )
            guard source != counted else { return }
            var input = HomeInput()
            input.accounts = try await copy.accounts()
            input.records = try await copy.records()
            input.moves = try await store.moves()
            input.categories = try await store.categories()
            input.settings = try await store.settings()
            input.usdRate = try await store.usdRate()
            input.checks = SyncChecks(try await store.checks())
            input.serverCursor = source.serverCursor
            input.queued = source.queued
            input.reviewSeen = source.seen
            input.regularChoices = source.regular
            let ready = input
            let summary = await OffMain.run(probe) { HomeSummary.make(ready, now: now) }
            builds += 1
            counted = source
            show(.ready(summary))
            remindLater(summary.regular.filter(source.regular.reminds), now: now)
        } catch {
            // Before the first unlock the copy cannot be opened: what is on screen stays
            Self.logger.error("Home not read: \(String(describing: error), privacy: .public)")
        }
    }

    /// The reminders planned off the read (#930): one plan at a time, the newest asked for next — a system that does not
    /// answer holds only the reminders, never Home.
    private func remindLater(_ payments: [RegularPayment], now: Date) {
        guard reminders != nil else { return }
        nextReminders = (payments, now)
        guard reminding == nil else { return }
        reminding = Task { [weak self] in
            while let self, let next = self.nextReminders {
                self.nextReminders = nil
                await self.remind(next.payments, now: next.now)
            }
            self?.reminding = nil
        }
    }

    /// The reminders planned again only when the plan changed.
    private func remind(_ payments: [RegularPayment], now: Date) async {
        guard let reminders else { return }
        let plan = RegularReminder.plan(payments, now: now)
            + [RegularReminder.recap(now: now), RegularReminder.statement(lastReview: statementReviewed(), now: now)]
            .compactMap { $0 }
        guard plan != reminded else { return }
        reminded = plan
        await reminders.replace(with: plan)
    }

    /// The state with the rows «Ок» is taking away left out; set only when it changed.
    private func show(_ next: State) {
        read = next
        var shown = next
        if case var .ready(summary) = next, !confirming.isEmpty {
            summary.review = summary.review.without(confirming)
            shown = .ready(summary)
        }
        if state != shown {
            state = shown
        }
    }

    private static func day(of moment: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = MonthRange.serverZone
        return RecordsIndex.day(of: moment, calendar: calendar)
    }
}
