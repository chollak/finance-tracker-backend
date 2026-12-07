import Foundation

/// «Цели» (roadmap №10): a goal of `GET /api/savings-goals` — how much, by when, saved on an account of its own or put
/// aside by hand.
struct SavingsGoal: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let targetMinor: Int
    let currency: String
    let accountId: String?
    let savedMinor: Int
    /// `YYYY-MM-DD`.
    let dueOn: String?
    let sortOrder: Int
}

/// What a goal's form sends: `POST` all of it, `PATCH` what changed.
struct SavingsGoalFields: Equatable, Sendable {
    var name: String?
    var targetMinor: Int?
    var currency: String?
    /// `.some(nil)` — no account any more: sent as `null`.
    var accountId: String??
    var savedMinor: Int?
    /// `.some(nil)` — no date any more.
    var dueOn: String??

    var isEmpty: Bool {
        name == nil && targetMinor == nil && currency == nil && accountId == nil && savedMinor == nil && dueOn == nil
    }

    var body: Data {
        var fields: [String: Any] = [:]
        if let name { fields["name"] = name }
        if let targetMinor { fields["targetMinor"] = targetMinor }
        if let currency { fields["currency"] = currency }
        if let accountId { fields["accountId"] = accountId ?? NSNull() }
        if let savedMinor { fields["savedMinor"] = savedMinor }
        if let dueOn { fields["dueOn"] = dueOn ?? NSNull() }
        return (try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])) ?? Data("{}".utf8)
    }
}

/// A goal as Home and «Цели» show it: saved of the target, the bar, and what it takes.
struct GoalLine: Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    /// «2 500 000 из 10 000 000 сум».
    let amounts: String
    /// 0...1 for the bar.
    let fraction: Double
    /// «Осталось 7 500 000 сум · по 1 250 000 сум в месяц до июня», «Цель достигнута».
    let caption: String
    let isDone: Bool
    /// On an account: its name.
    let accountName: String?

    /// `balances` — the accounts' balances as Home counts them, by id; `today` — `YYYY-MM-DD`.
    static func make(_ goal: SavingsGoal, balances: [String: Int], accountNames: [String: String], today: String) -> GoalLine {
        let saved = goal.accountId.map { balances[$0] ?? 0 } ?? goal.savedMinor
        let left = max(goal.targetMinor - saved, 0)
        let fraction = goal.targetMinor > 0 ? min(max(Double(saved) / Double(goal.targetMinor), 0), 1) : 0
        let done = left == 0
        let amounts = "\(MoneyText.bare(minor: max(saved, 0), currency: goal.currency)) из "
            + MoneyText.format(minor: goal.targetMinor, currency: goal.currency)
        var caption: String
        if done {
            caption = "Цель достигнута"
        } else {
            caption = "Осталось \(MoneyText.format(minor: left, currency: goal.currency))"
            if let due = goal.dueOn, let months = monthsLeft(from: today, to: due) {
                if months <= 0 {
                    caption += " · срок прошёл"
                } else {
                    let monthly = (left + months - 1) / months
                    caption += " · по \(MoneyText.format(minor: monthly, currency: goal.currency)) в месяц до \(dueWords(due))"
                }
            }
        }
        return GoalLine(
            id: goal.id, name: goal.name, amounts: amounts, fraction: fraction, caption: caption, isDone: done,
            accountName: goal.accountId.flatMap { accountNames[$0] }
        )
    }

    /// The months to put money aside in: 7 December → 1 June is 6 (December to May); a date this month — 1; past — 0.
    static func monthsLeft(from today: String, to due: String) -> Int? {
        let a = today.split(separator: "-").compactMap { Int($0) }
        let b = due.split(separator: "-").compactMap { Int($0) }
        guard a.count == 3, b.count == 3 else { return nil }
        if due < today { return 0 }
        return max((b[0] - a[0]) * 12 + (b[1] - a[1]), 1)
    }

    private static let genitive = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа",
                                   "сентября", "октября", "ноября", "декабря"]

    /// «1 июня».
    static func dueWords(_ day: String) -> String {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, (1...12).contains(parts[1]) else { return day }
        return "\(parts[2]) \(genitive[parts[1] - 1])"
    }
}
