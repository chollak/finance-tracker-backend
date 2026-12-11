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
        #expect(after.expense.value == "\(Self.minus)30\(Self.nbsp)000\(Self.nbsp)сум")
    }

    /// `UNUserNotificationCenter` while the system asks for notifications: it does not answer (#930).
    private struct SilentReminders: RegularReminderCenter {
        func replace(with reminders: [RegularReminder]) async {
            try? await Task.sleep(for: .seconds(3600))
        }
    }

    @Test("напоминания, которые не отвечают, не держат главную: правка после первого чтения видна сразу (#930)")
    func remindersDoNotHoldHome() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        let home = HomeModel(
            copy: harness.copy, memory: MemoryBalanceCheck(), now: { Date(timeIntervalSince1970: 1_797_318_000) },
            reminders: SilentReminders()
        )
        await home.reload()
        guard case .ready = home.state else {
            Issue.record("главная не прочиталась: \(home.state)")
            return
        }

        try await harness.copy.edit("rec-1", [.amountMinor: .int(3_000_000)])
        await home.queueChanged(await harness.queue.state())

        guard case let .ready(after) = home.state else {
            Issue.record("главная не прочиталась: \(home.state)")
            return
        }
        #expect(after.card.amount == "\(Self.minus)30\(Self.nbsp)000")
    }

    /// The server counted «Карта» as 20 000 сум of expenses, the copy as 25 000.
    private static let differentChecks = JSONValue.object([
        "cursor": .number(10),
        "accounts": .array([.object(["id": .string(CopyFixtures.card), "balanceMinor": .number(-2_000_000)])]),
        "totalMinor": .number(-2_000_000),
        "month": .object([
            "from": .string("2026-12-01"), "to": .string("2026-12-31"), "incomeMinor": .number(0),
            "expenseMinor": .number(2_000_000), "needsReviewCount": .number(0),
        ]),
    ])

    @Test(
        "числа сервера — только для копии того аккаунта, для которого их нашла сверка; курсор другого не действует (#528)",
        arguments: [CopyFixtures.owner, CopyFixtures.otherOwner]
    )
    func serverNumbersOfAccount(_ counted: String) async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        try await harness.store.apply(
            SyncPage(epoch: "epoch-1", cursor: 10, checks: Self.differentChecks), owner: CopyFixtures.owner,
            generation: harness.store.generation, at: Date()
        )
        let home = Self.home(harness, memory: MemoryBalanceCheck(serverNumbers: ServerNumbers(owner: counted, cursor: 10)))

        await home.reload()

        guard case let .ready(summary) = home.state else {
            Issue.record("главная не прочиталась: \(home.state)")
            return
        }
        let shown = counted == CopyFixtures.owner ? "20" : "25"
        #expect(summary.card.amount == "\(Self.minus)\(shown)\(Self.nbsp)000")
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
