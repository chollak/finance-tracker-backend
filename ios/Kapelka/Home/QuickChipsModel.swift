import Foundation
import Observation
import os

/// The quick chips of the capture sheet (#655), counted from the copy on the phone by the server's rule — no request,
/// so they are there without a connection too. Ready before the sheet opens: worked out at launch and again on each
/// change of the copy, from the last 30 days only (`LocalStore.records(from:)`), off the main thread; the same copy on
/// the same day is not counted twice.
@MainActor
@Observable
final class QuickChipsModel {
    private static let logger = Logger(subsystem: "kapelka", category: "quick-chips")

    private struct Source: Equatable {
        let revision: Int
        let day: String
    }

    private(set) var chips: [QuickChip] = []
    /// How many times the chips were counted (the tests count them).
    @ObservationIgnored private(set) var builds = 0

    private let copy: OfflineCopy
    private let now: @Sendable () -> Date
    @ObservationIgnored private let probe: OffMainProbe?
    @ObservationIgnored private var counted: Source?
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var readAgain = false

    init(copy: OfflineCopy, now: @escaping @Sendable () -> Date = { Date() }, probe: OffMainProbe? = nil) {
        self.copy = copy
        self.now = now
        self.probe = probe
    }

    /// Counts again whenever the copy changes, for as long as the app runs.
    func watch() async {
        await reload()
        for await _ in await copy.changes() {
            await reload()
        }
    }

    /// When it returns, a count that began after the call is in `chips`. One at a time: calls during one join it.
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
        let store = copy.store
        let today = TashkentDay.of(now())
        let source = Source(revision: await store.revision, day: today)
        guard source != counted else { return }
        do {
            guard try await store.meta().hasCopy else {
                counted = source
                if !chips.isEmpty { chips = [] }
                return
            }
            let records = try await store.records(from: FrequentRecords.firstDay(endingOn: today))
            let categories = try await store.categories()
            let accounts = try await store.accounts()
            let defaultAccount = QuickChips.defaultAccountId(try await store.settings())
            let made = await OffMain.run(probe) {
                QuickChips.make(
                    frequent: FrequentRecords.pick(records, today: today),
                    categories: categories,
                    accounts: accounts,
                    defaultAccountId: defaultAccount
                )
            }
            builds += 1
            counted = source
            if made != chips {
                chips = made
            }
        } catch {
            // Before the first unlock the copy cannot be opened: the chips on screen stay
            Self.logger.error("Chips not counted: \(String(describing: error), privacy: .public)")
        }
    }
}
