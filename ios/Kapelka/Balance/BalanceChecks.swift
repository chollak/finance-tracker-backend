import Foundation
import Observation

/// The accounts of one screen checked with «Сверить» (#640): the adjustment each got, and «Вернуть» for it — the
/// adjustment deleted on the server, as «Отменить» of the Mini App does.
@MainActor
@Observable
final class BalanceChecks {
    private(set) var adjusted: [String: BalanceAdjustment] = [:]
    private(set) var undoing: Set<String> = []
    /// Why «Вернуть» of an account did not go through.
    private(set) var problems: [String: String] = [:]
    /// Each adjustment saved: the screen's success haptic.
    private(set) var savedCount = 0
    /// Each adjustment kept with a warning, each «Вернуть» that did not go: the screen's warning haptic.
    private(set) var warningCount = 0

    let adjuster: BalanceAdjuster

    init(adjuster: BalanceAdjuster) {
        self.adjuster = adjuster
    }

    func correction(for target: BalanceTarget) -> BalanceCorrection {
        BalanceCorrection(target: target, adjuster: adjuster)
    }

    func saved(_ adjustment: BalanceAdjustment, for accountId: String) {
        adjusted[accountId] = adjustment
        problems[accountId] = nil
        if adjustment.needsRecheck {
            warningCount += 1
        } else {
            savedCount += 1
        }
    }

    /// The balance shown for the account: the one typed once checked.
    func balance(of accountId: String, counted: Int) -> Int {
        adjusted[accountId]?.balanceMinor ?? counted
    }

    /// «Сверено · корректировка +50 000 сум», «Сверено · совпадает»; `nil` — not checked here.
    func line(of accountId: String, currency: String) -> String? {
        guard let adjustment = adjusted[accountId] else { return nil }
        guard adjustment.differenceMinor != 0 else { return "Сверено · совпадает с банком" }
        let difference = MoneyText.format(minor: adjustment.differenceMinor, currency: currency, sign: .always)
        return "Сверено · корректировка \(difference)"
    }

    /// A record came while the adjustment went and it could not be taken back (#670): its amount may count twice.
    func warning(of accountId: String) -> String? {
        adjusted[accountId]?.needsRecheck == true
            ? "Пока сверяли, пришла новая запись — верните корректировку и сверьте ещё раз" : nil
    }

    /// «Вернуть»: the adjustment deleted; one that wrote nothing — the balance matched — is only forgotten.
    func undo(_ accountId: String) async {
        guard let adjustment = adjusted[accountId], !undoing.contains(accountId) else { return }
        guard adjustment.isWritten else {
            adjusted[accountId] = nil
            return
        }
        undoing.insert(accountId)
        defer { undoing.remove(accountId) }
        do {
            try await adjuster.undo(adjustment.moveId)
            adjusted[accountId] = nil
            problems[accountId] = nil
        } catch {
            problems[accountId] = error.message
            warningCount += 1
        }
    }
}
