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
    }

    private static let logger = Logger(subsystem: "kapelka", category: "home")

    private(set) var state: State = .loading
    /// A pull is under way.
    private(set) var isRefreshing = false
    /// How many times the summary was counted (the tests count them).
    @ObservationIgnored private(set) var builds = 0

    private let copy: OfflineCopy
    private let memory: any BalanceCheckMemory
    private let now: @Sendable () -> Date
    @ObservationIgnored private let probe: OffMainProbe?
    @ObservationIgnored private var queued = 0
    @ObservationIgnored private var operations: [RecordOperation] = []
    @ObservationIgnored private var readyRecords: [Capture] = []
    @ObservationIgnored private var counted: Source?
    /// The reads run one after another; calls during one join it with one more pass after it.
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var readAgain = false

    init(
        copy: OfflineCopy,
        memory: any BalanceCheckMemory,
        now: @escaping @Sendable () -> Date = { Date() },
        probe: OffMainProbe? = nil
    ) {
        self.copy = copy
        self.memory = memory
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
                state = .noCopy
                return
            }
            let now = now()
            // Only those the check found for this account's copy (#528)
            let source = Source(
                version: version.rows, queued: queued, serverCursor: memory.serverCursor(of: meta.owner),
                day: Self.day(of: now)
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
            let ready = input
            let summary = await OffMain.run(probe) { HomeSummary.make(ready, now: now) }
            builds += 1
            counted = source
            if state != .ready(summary) {
                state = .ready(summary)
            }
        } catch {
            // Before the first unlock the copy cannot be opened: what is on screen stays
            Self.logger.error("Home not read: \(String(describing: error), privacy: .public)")
        }
    }

    private static func day(of moment: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = MonthRange.serverZone
        return RecordsIndex.day(of: moment, calendar: calendar)
    }
}
