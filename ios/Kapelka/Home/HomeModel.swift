import Foundation
import Observation
import os

/// The tab «Главная» (#482): the copy on the phone with the waiting operations laid over it, counted by the server's
/// formulas — no request of its own. It reads again on every change of the copy and of the queue's operations, so an
/// edit without a connection changes the balance at once.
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

    private static let logger = Logger(subsystem: "kapelka", category: "home")

    private(set) var state: State = .loading
    /// A pull is under way.
    private(set) var isRefreshing = false

    private let copy: OfflineCopy
    private let memory: any BalanceCheckMemory
    private let now: @Sendable () -> Date
    private var queued = 0
    private var operations: [RecordOperation] = []

    init(copy: OfflineCopy, memory: any BalanceCheckMemory, now: @escaping @Sendable () -> Date = { Date() }) {
        self.copy = copy
        self.memory = memory
        self.now = now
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
        let pending = QueueStatus.pendingCount(state)
        guard pending != queued || state.operations != operations else { return }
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

    func reload() async {
        do {
            let store = copy.store
            let meta = try await store.meta()
            guard meta.hasCopy else {
                state = .noCopy
                return
            }
            var input = HomeInput()
            input.accounts = try await store.accounts()
            input.records = try await copy.records()
            input.moves = try await store.moves()
            input.categories = try await store.categories()
            input.settings = try await store.settings()
            input.usdRate = try await store.usdRate()
            input.checks = SyncChecks(try await store.checks())
            // Only those the check found for this account's copy (#528)
            input.serverCursor = memory.serverCursor(of: meta.owner)
            input.queued = queued
            state = .ready(HomeSummary.make(input, now: now()))
        } catch {
            // Before the first unlock the copy cannot be opened: what is on screen stays
            Self.logger.error("Home not read: \(String(describing: error), privacy: .public)")
        }
    }
}
