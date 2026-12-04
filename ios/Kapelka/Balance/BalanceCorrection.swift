import Foundation
import Observation

/// The account whose balance is checked, with the balance Kapelka counts for it now.
struct BalanceTarget: Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let currency: String
    let balanceMinor: Int
}

/// What the balance field takes (#640): the system's keypad, as the record card's amount (`AmountEntry`) — сумы whole,
/// dollars with two digits after a comma — and a zero too: an account may hold nothing.
enum BalanceEntry {
    /// What the field shows of what was typed; «0» for zeros alone.
    static func formatted(_ typed: String, currency: String) -> String {
        let text = AmountEntry.formatted(typed, currency: currency)
        return text.isEmpty && typed.contains(where: { $0.isASCII && $0.isNumber }) ? "0" : text
    }

    /// The balance in minor units; `nil` — nothing typed.
    static func minor(_ typed: String, currency: String) -> Int? {
        let text = formatted(typed, currency: currency)
        guard !text.isEmpty else { return nil }
        return AmountEntry.minor(text, currency: currency) ?? 0
    }
}

/// How the app writes an adjustment: the client, with the queue sent first and the copy brought up after. The tests
/// give their own.
struct BalanceAdjuster: Sendable {
    var adjust: @Sendable (_ accountId: String, _ balanceMinor: Int) async throws(BalanceFailure) -> BalanceAdjustment
    var undo: @Sendable (_ moveId: String) async throws(BalanceFailure) -> Void

    /// The queue goes first: a record still on the phone is not in the server's balance, so the difference would take
    /// it in, and the record would count again once sent. What still waits after a pass refuses the adjustment. The
    /// copy, Home and «Записи» get the adjustment by the usual synchronisation (#480), not waited for.
    static func live(
        client: BalanceClient,
        waiting: @escaping @Sendable () async -> Int,
        send: @escaping @Sendable () async -> Void,
        sync: @escaping @Sendable () async -> Void
    ) -> BalanceAdjuster {
        BalanceAdjuster(
            adjust: { accountId, balanceMinor throws(BalanceFailure) in
                if await waiting() > 0 {
                    await send()
                    let still = await waiting()
                    if still > 0 { throw .queueWaiting(still) }
                }
                let adjustment = try await client.adjust(accountId: accountId, balanceMinor: balanceMinor)
                Task { await sync() }
                return adjustment
            },
            undo: { moveId throws(BalanceFailure) in
                try await client.remove(moveId: moveId)
                Task { await sync() }
            }
        )
    }

    /// Records waiting to go and edits of the copy not yet sent: each may change a balance on the server.
    static func waiting(_ state: QueueState) -> Int {
        QueueStatus.pendingCount(state) + state.operations.count
    }
}

/// «Сверить остаток» (#640, board «Сверить остаток»): the balance as in the bank, typed over the one Kapelka counts —
/// pale until the first digit — and before saving, what Kapelka has and the adjustment that would be written. Saving
/// needs the server at hand (`BalanceFailure`); the sheet stays open with what was typed when it does not go.
@MainActor
@Observable
final class BalanceCorrection: Identifiable {
    let target: BalanceTarget
    /// What was typed, as the field shows it.
    private(set) var typed = ""

    private(set) var isSaving = false
    /// Why the last «Сверить» did not go through.
    private(set) var problem: String?
    /// The adjustment written; the sheet closes on it.
    private(set) var saved: BalanceAdjustment?

    private let adjuster: BalanceAdjuster

    init(target: BalanceTarget, adjuster: BalanceAdjuster) {
        self.target = target
        self.adjuster = adjuster
    }

    /// The field's text: grouped as typed; a new digit clears the last failure.
    func type(_ text: String) {
        let shown = BalanceEntry.formatted(text, currency: target.currency)
        guard shown != typed else { return }
        typed = shown
        problem = nil
    }

    var balanceMinor: Int? { BalanceEntry.minor(typed, currency: target.currency) }

    /// The typed balance less Kapelka's; `nil` before a digit.
    var differenceMinor: Int? { balanceMinor.map { $0 - target.balanceMinor } }

    /// «3 180 000» — Kapelka's balance, pale in the empty field.
    var placeholder: String {
        (target.balanceMinor < 0 ? MoneyText.minus : "") + AmountEntry.text(of: target.balanceMinor, currency: target.currency)
    }

    /// «сум», «USD».
    var unit: String { MoneyText.unit(target.currency) }

    var current: String { MoneyText.format(minor: target.balanceMinor, currency: target.currency) }

    /// What the sheet says under the amount.
    var note: String {
        guard let difference = differenceMinor else { return "Введите остаток, как в банке или в кошельке" }
        guard difference != 0 else { return "Совпадает с Kapelka — исправлять нечего" }
        return "Запишется корректировкой — в расходы и аналитику не попадёт"
    }

    /// «+50 000 сум», «−12 500 сум»; `nil` — nothing to correct.
    var correction: String? {
        guard let difference = differenceMinor, difference != 0 else { return nil }
        return MoneyText.format(minor: difference, currency: target.currency, sign: .always)
    }

    var canSave: Bool { correction != nil && !isSaving }

    func save() async {
        guard canSave, let balanceMinor else { return }
        isSaving = true
        defer { isSaving = false }
        do {
            saved = try await adjuster.adjust(target.id, balanceMinor)
        } catch {
            problem = error.message
        }
    }
}
