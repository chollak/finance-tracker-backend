import Foundation
import Testing
@testable import Kapelka

/// The tab «Главная» over the copy and the queue (#482): no copy yet, the copy counted, and an edit without a
/// connection changing the balance at once.
@Suite("Главная из копии")
@MainActor
struct HomeModelTests {
    private static let nbsp = "\u{00A0}"
    private static let minus = "\u{2212}"

    private static func home(_ harness: OfflineHarness, memory: MemoryBalanceCheck = MemoryBalanceCheck()) -> HomeModel {
        HomeModel(copy: harness.copy, memory: memory, now: { Date(timeIntervalSince1970: 1_797_318_000) })
    }

    @Test("копии ещё нет — главная говорит об этом, а не рисует нули")
    func noCopy() async throws {
        let harness = try OfflineHarness()
        let home = Self.home(harness)

        await home.reload()

        #expect(home.state == .noCopy)
    }

    @Test("правка суммы без связи сразу меняет остаток и расход месяца")
    func editChangesBalance() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        let home = Self.home(harness)
        await home.reload()
        guard case let .ready(before) = home.state else {
            Issue.record("главная не прочиталась: \(home.state)")
            return
        }
        #expect(before.card.amount == "\(Self.minus)25\(Self.nbsp)000")

        try await harness.copy.edit("rec-1", [.amountMinor: .int(3_000_000)])
        await home.queueChanged(await harness.queue.state())

        guard case let .ready(after) = home.state else {
            Issue.record("главная не прочиталась: \(home.state)")
            return
        }
        #expect(after.card.amount == "\(Self.minus)30\(Self.nbsp)000")
        #expect(after.expense.value == "\(Self.minus)30\(Self.nbsp)000")
    }

    @Test("фраза в очереди — строкой «1 в очереди», суммы те же")
    func queuedPhrase() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        let home = Self.home(harness)
        try await harness.queue.add("такси 18к")

        await home.queueChanged(await harness.queue.state())

        guard case let .ready(summary) = home.state else {
            Issue.record("главная не прочиталась: \(home.state)")
            return
        }
        #expect(summary.queued == "1 в очереди")
        #expect(summary.card.amount == "\(Self.minus)25\(Self.nbsp)000")
    }
}
