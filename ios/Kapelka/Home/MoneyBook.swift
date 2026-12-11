import Foundation

/// An account with the balance the phone counted (#482).
struct AccountBalance: Equatable, Sendable, Identifiable {
    let account: CopyAccount
    /// Minor units of the account's currency.
    let balanceMinor: Int

    var id: String { account.id }
}

/// Balances and the total of the visible accounts in сум — `summarizeAccounts` of the server.
struct AccountsSummary: Equatable, Sendable {
    /// Every account, hidden ones too, in the copy's order.
    let accounts: [AccountBalance]
    let totalMinor: Int
    /// A visible dollar account is left out of the total: there is no rate yet.
    let missingRate: Bool
}

/// The month's sums — the rules of `summarizePeriod` (`src/modules/transaction/domain/periodTotals.ts`) that Home shows.
struct MonthTotals: Equatable, Sendable {
    var incomeMinor = 0
    var expenseMinor = 0
    /// Records awaiting review: in neither sum.
    var needsReviewCount = 0
    /// Dollar records left out: there is no rate yet.
    var missingRate = false
}

/// The money formulas of the server, on the phone (`ios-offline-sync.md`, раздел 5): the copy's rows in, the same
/// numbers out as `balanceChanges` with `AccountBook`, `convertUsdToUzsMinor` and `summarizePeriod`. Held to them by the
/// shared examples of `tests/fixtures/sync/money-cases.json` (`MoneyCasesTests`). Integer arithmetic only.
struct MoneyBook: Sendable {
    let accounts: [CopyAccount]
    let records: [CopyRecord]
    let moves: [CopyMove]
    /// The rate in effect, сум×100 per 1 USD: the user's own, else the Central Bank's; `nil` — none yet.
    let usdRateMinor: Int?

    // MARK: - Balances

    /// `openingBalanceMinor` plus each record and move that counts (`countsInBalance`), per account.
    func balances() -> AccountsSummary {
        var changes: [String: Int] = [:]
        let byId = Dictionary(accounts.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        for record in records where !record.isArchived && !record.isDeleted {
            guard let id = record.accountId, let account = byId[id], record.currency == account.currency,
                  Self.countsInBalance(account, date: record.date, createdAt: record.createdAt) else { continue }
            changes[id, default: 0] += record.type == .income ? record.amountMinor : -record.amountMinor
        }
        for move in moves where move.deletedAt == nil {
            if let to = byId[move.toAccountId], Self.countsInBalance(to, date: move.date, createdAt: move.createdAt) {
                changes[to.id, default: 0] += move.toAmountMinor
            }
            // An adjustment has no «from»; SQL's `-NULL` adds nothing either
            if let fromId = move.fromAccountId, let from = byId[fromId], let amount = move.fromAmountMinor,
               Self.countsInBalance(from, date: move.date, createdAt: move.createdAt) {
                changes[from.id, default: 0] -= amount
            }
        }
        let balances = accounts.map { AccountBalance(account: $0, balanceMinor: $0.openingBalanceMinor + changes[$0.id, default: 0]) }
        return Self.summary(balances, usdRateMinor: usdRateMinor)
    }

    /// The total of the visible accounts in сум, dollars at the rate (`summarizeAccounts`).
    static func summary(_ balances: [AccountBalance], usdRateMinor: Int?) -> AccountsSummary {
        let visible = balances.filter { !$0.account.isHidden }
        let hasUsd = visible.contains { $0.account.currency == "USD" }
        let total = visible.reduce(0) { total, balance in
            if balance.account.currency == "UZS" { return total + balance.balanceMinor }
            guard balance.account.currency == "USD", let rate = usdRateMinor else { return total }
            return total + uzsMinor(usdMinor: balance.balanceMinor, rateMinor: rate)
        }
        // Only a dollar balance that is not zero is left out without a rate: a dollar account at 0 changes no total
        let usdLeftOut = hasUsd && visible.contains { $0.account.currency == "USD" && $0.balanceMinor != 0 }
        return AccountsSummary(accounts: balances, totalMinor: total, missingRate: usdLeftOut && usdRateMinor == nil)
    }

    /// From the opening date on; on the opening day with `openingAt` only what was written from that second on — a
    /// moment missing or unreadable is not (the server's `strftime` gives NULL there).
    static func countsInBalance(_ account: CopyAccount, date: String, createdAt: String?) -> Bool {
        // A slice, not a new string: it runs for every record of the history (#658)
        let day = date.prefix(10)
        if day != account.openingDate { return day > account.openingDate }
        guard let openingAt = account.openingAt else { return true }
        guard let written = createdAt.flatMap(ServerMoment.second), let opened = ServerMoment.second(openingAt) else {
            return false
        }
        return written >= opened
    }

    // MARK: - The month

    /// Income and real expenses of the month's records, not deleted, not archived, by their day.
    func month(_ range: MonthRange) -> MonthTotals {
        var totals = MonthTotals()
        for record in records where !record.isArchived && !record.isDeleted && range.contains(record.date) {
            guard let minor = Self.uzsMinor(of: record, usdRateMinor: usdRateMinor) else {
                totals.missingRate = true
                continue
            }
            if record.needsReview {
                totals.needsReviewCount += 1
                continue
            }
            switch Self.countsAs(record, refunds: true) {
            case .income?: totals.incomeMinor += minor
            case .expense?: totals.expenseMinor += Self.isRefund(record) ? -minor : minor
            case nil: continue
            }
        }
        return totals
    }

    /// A record's amount in сум, or `nil` for dollars without a rate (`uzsMinorOf`).
    static func uzsMinor(of record: CopyRecord, usdRateMinor: Int?) -> Int? {
        guard record.currency == "USD" else { return record.amountMinor }
        return usdRateMinor.map { uzsMinor(usdMinor: record.amountMinor, rateMinor: $0) }
    }

    /// Money given back for a spending (#934, `isRefund`): colleagues' share of a lunch — a negative expense in its
    /// own category («Возврат»), never income.
    static func isRefund(_ record: CopyRecord) -> Bool {
        record.semanticType == "reimbursement"
    }

    /// A record's amount in сум as it counts in the sums: a refund takes off (`countedMinorOf`); `nil` for dollars
    /// without a rate.
    static func countedMinor(of record: CopyRecord, usdRateMinor: Int?) -> Int? {
        guard let minor = uzsMinor(of: record, usdRateMinor: usdRateMinor) else { return nil }
        return isRefund(record) ? -minor : minor
    }

    /// Income or a real expense; movements of own money count as neither (`countsAs`, `normalizeSemanticType`).
    /// `refunds` — the sums' rule: a refund counts as an expense taken back (#934); without it, as the movement it is
    /// (the regular payments and the recap look for spending only).
    static func countsAs(_ record: CopyRecord, refunds: Bool = false) -> Record.Kind? {
        if refunds, isRefund(record) { return .expense }
        let known = ["expense", "income", "own_transfer", "saving_deposit", "debt", "reimbursement", "cash_withdrawal",
                     "group_payment"]
        let semantic: String = if record.type == .income && record.semanticType == "expense" {
            "income"
        } else if known.contains(record.semanticType) {
            record.semanticType
        } else {
            record.type.rawValue
        }
        switch semantic {
        case "income": return .income
        case "expense": return .expense
        default: return nil
        }
    }

    // MARK: - Dollars

    /// Cents × the rate to whole сум, half away from zero, in tiyin (`convertUsdToUzsMinor`). Full width: a large
    /// balance times the rate does not fit in 64 bits.
    static func uzsMinor(usdMinor: Int, rateMinor: Int) -> Int {
        let product = usdMinor.magnitude.multipliedFullWidth(by: rateMinor.magnitude)
        let divisor: UInt = 100 * 100
        let (quotient, remainder) = divisor.dividingFullWidth(product)
        let sum = Int(quotient) + (remainder * 2 >= divisor ? 1 : 0)
        let negative = (usdMinor < 0) != (rateMinor < 0)
        return (negative ? -sum : sum) * 100
    }
}

/// A month as `YYYY-MM-DD` bounds (`monthOf` of the server).
struct MonthRange: Equatable, Sendable {
    let from: String
    let to: String

    /// The month of a day `YYYY-MM-DD`.
    init?(containing day: String) {
        let parts = day.prefix(10).split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, (1...12).contains(parts[1]) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        guard let first = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: 1)),
              let days = calendar.range(of: .day, in: .month, for: first)?.count else { return nil }
        let prefix = String(format: "%04d-%02d", parts[0], parts[1])
        from = "\(prefix)-01"
        to = String(format: "%@-%02d", prefix, days)
    }

    init(from: String, to: String) {
        self.from = from
        self.to = to
    }

    /// The server's zone: in a trip Home shows the month the Mini App shows (раздел 5).
    static let serverZone = TimeZone(identifier: "Asia/Tashkent")!

    /// The month of this moment in Tashkent.
    static func current(at moment: Date) -> MonthRange? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = serverZone
        let parts = calendar.dateComponents([.year, .month, .day], from: moment)
        guard let year = parts.year, let month = parts.month else { return nil }
        return MonthRange(containing: String(format: "%04d-%02d-01", year, month))
    }

    /// 1…12.
    var month: Int { Int(from.dropFirst(5).prefix(2)) ?? 1 }

    /// By the record's day — the first ten characters, so records of before FT-100 with a full moment count too.
    func contains(_ date: String) -> Bool {
        let day = date.prefix(10)
        return day >= from && day <= to
    }
}

extension ServerMoment {
    /// Whole seconds since 1970, from ISO 8601 with any zone or SQLite's «YYYY-MM-DD HH:MM:SS» (UTC): records keep
    /// `createdAt` to the second, so moments are compared to the second.
    static func second(_ text: String) -> Int? {
        var iso = text.replacingOccurrences(of: " ", with: "T")
        // A zone is «Z», «+hh:mm» or «-hh:mm» after the time; the date's own dashes are in its first ten characters
        let hasZone = iso.hasSuffix("Z") || iso.dropFirst(10).contains { $0 == "+" || $0 == "-" }
        if !hasZone { iso += "Z" }
        return parse(iso).map { Int(floor($0.timeIntervalSince1970)) }
    }
}
