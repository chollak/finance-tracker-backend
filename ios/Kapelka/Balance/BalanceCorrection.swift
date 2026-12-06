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

    /// The field's type size (#670): `base` until the text no longer fits `width`, then smaller, so a long balance at
    /// the largest type shows whole — a text field does not shrink its text itself. Heavy figures are ~0.62 em wide.
    static func fontSize(base: CGFloat, width: CGFloat, text: String) -> CGFloat {
        guard width > 0, !text.isEmpty else { return base }
        let fitting = width / (CGFloat(text.count) * 0.66)
        return max(12, min(base, fitting.rounded(.down)))
    }

    /// The balance in minor units; `nil` — nothing typed.
    static func minor(_ typed: String, currency: String) -> Int? {
        let text = formatted(typed, currency: currency)
        guard !text.isEmpty else { return nil }
        return AmountEntry.minor(text, currency: currency) ?? 0
    }
}

/// What the queue holds when an adjustment goes (#670): how much still waits, and every record and edit in it — a new
/// one that comes while the request is out, sent or not, may not be in the balance the server counted from.
struct BalanceQueueMark: Equatable, Sendable {
    /// Records waiting to go and edits of the copy not yet sent: each may change a balance on the server.
    let waiting: Int
    let ids: Set<UUID>

    init(waiting: Int, ids: Set<UUID> = []) {
        self.waiting = waiting
        self.ids = ids
    }

    static func of(_ state: QueueState) -> BalanceQueueMark {
        BalanceQueueMark(
            waiting: QueueStatus.pendingCount(state) + state.operations.count,
            ids: Set(state.captures.map(\.id)).union(state.operations.map(\.id))
        )
    }

    /// Something came after `earlier`, taken with nothing waiting: one waiting now, or one not there then.
    func arrived(after earlier: BalanceQueueMark) -> Bool {
        waiting > 0 || !ids.isSubset(of: earlier.ids)
    }
}

/// How the app writes an adjustment: the client, with the queue sent first and the copy brought up after. The tests
/// give their own.
struct BalanceAdjuster: Sendable {
    var adjust: @Sendable (_ accountId: String, _ balanceMinor: Int) async throws(BalanceFailure) -> BalanceAdjustment
    var undo: @Sendable (_ moveId: String) async throws(BalanceFailure) -> Void
    /// The balance Kapelka counts for the account now, from the copy as Home counts it (#670); `nil` — unknown.
    var balance: @Sendable (_ accountId: String) async -> Int? = { _ in nil }

    /// The queue goes first: a record still on the phone is not in the server's balance, so the difference would take
    /// it in, and the record would count again once sent. What still waits after a pass refuses the adjustment; what
    /// came while the request was out takes it back (#670). The copy, Home and «Записи» get the adjustment by the usual
    /// synchronisation (#480), not waited for — but for «already matches»: a repeat after a lost answer looks in the
    /// copy for the adjustment the first request wrote, so «Вернуть» has it.
    static func live(
        client: BalanceClient,
        waiting: @escaping @Sendable () async -> BalanceQueueMark,
        send: @escaping @Sendable () async -> Void,
        sync: @escaping @Sendable () async -> Void,
        balance: @escaping @Sendable (_ accountId: String) async -> Int? = { _ in nil },
        writtenRecently: @escaping @Sendable (_ accountId: String, _ now: Date) async -> CopyMove? = { _, _ in nil }
    ) -> BalanceAdjuster {
        BalanceAdjuster(
            adjust: { accountId, balanceMinor throws(BalanceFailure) in
                var mark = await waiting()
                if mark.waiting > 0 {
                    await send()
                    mark = await waiting()
                    if mark.waiting > 0 { throw .queueWaiting(mark.waiting) }
                }
                let adjustment = try await client.adjust(accountId: accountId, balanceMinor: balanceMinor)
                if await waiting().arrived(after: mark) {
                    try await takeBack(adjustment, client: client, sync: sync)
                    var kept = adjustment
                    kept.needsRecheck = true
                    return kept
                }
                guard !adjustment.isWritten else {
                    Task { await sync() }
                    return adjustment
                }
                await sync()
                // Around the server's clock when it said (#686): a phone's clock minutes off would miss the adjustment
                let now = adjustment.answeredAt ?? Date()
                guard let move = await writtenRecently(accountId, now) else { return adjustment }
                return BalanceAdjustment(moveId: move.id, balanceMinor: balanceMinor, differenceMinor: move.toAmountMinor)
            },
            undo: { moveId throws(BalanceFailure) in
                try await client.remove(moveId: moveId)
                Task { await sync() }
            },
            balance: balance
        )
    }

    /// A record came while the adjustment went: it is deleted, and the sheet asks to check again. Returns only when
    /// the delete did not go through — the adjustment stays, to be marked.
    private static func takeBack(
        _ adjustment: BalanceAdjustment, client: BalanceClient, sync: @escaping @Sendable () async -> Void
    ) async throws(BalanceFailure) {
        guard adjustment.isWritten else { throw .recordArrived }
        do {
            try await client.remove(moveId: adjustment.moveId)
        } catch {
            Task { await sync() }
            return
        }
        throw .recordArrived
    }

    /// How long ago a request whose answer was lost may have written: a check this morning is not this check.
    static let lostAnswerWindow: TimeInterval = 10 * 60

    /// The account's adjustment written moments ago, the newest (#670): what a request of this check whose answer was
    /// lost wrote — not one of an earlier check today, which «Вернуть» must not delete. A few minutes of the server's
    /// clock ahead of the phone's are let through.
    static func writtenRecently(_ moves: [CopyMove], accountId: String, now: Date) -> CopyMove? {
        let from = now.addingTimeInterval(-lostAnswerWindow)
        let to = now.addingTimeInterval(lostAnswerWindow)
        return moves
            .filter { move in
                guard move.kind == "adjustment", move.toAccountId == accountId, move.deletedAt == nil,
                      let created = move.createdAt.flatMap(Self.moment) else { return false }
                return created >= from && created <= to
            }
            .max { $0.seq < $1.seq }
    }

    /// The server's ISO moment, with the milliseconds it sends (`2026-12-05T09:17:50.123Z`) or without. The styles are
    /// made once (`ios/UX.md`).
    private static func moment(_ text: String) -> Date? {
        (try? Date(text, strategy: withFraction)) ?? (try? Date(text, strategy: wholeSeconds))
    }

    private static let withFraction = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let wholeSeconds = Date.ISO8601FormatStyle()
}

/// «Сверить остаток» (#640, board «Сверить остаток»): the balance as in the bank, typed over the one Kapelka counts —
/// pale until the first digit — and before saving, what Kapelka has and the adjustment that would be written. Saving
/// needs the server at hand (`BalanceFailure`); the sheet stays open with what was typed when it does not go.
@MainActor
@Observable
final class BalanceCorrection: Identifiable {
    /// Its balance is Kapelka's as the screen that opened the sheet had it, then as the copy has it now (`refresh`).
    private(set) var target: BalanceTarget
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
            // The queue may have gone, a record come: what the next «Сверить» is weighed against is read again
            await refresh()
        }
    }

    /// Kapelka's balance read again from the copy (#670): the screen that opened the sheet may hold an older one —
    /// «Готово» of a statement keeps the balance of its commit.
    func refresh() async {
        guard let fresh = await adjuster.balance(target.id), fresh != target.balanceMinor else { return }
        target = BalanceTarget(id: target.id, name: target.name, currency: target.currency, balanceMinor: fresh)
    }
}
