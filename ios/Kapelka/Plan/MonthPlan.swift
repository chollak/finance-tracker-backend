import Foundation

/// The month's plan on Home's balance card (roadmap №7, #815): «Потрачено 1 200 000 из 3 000 000 сум» with its bar,
/// and «Можно ещё 180 000 сум в день до 31 декабря» — what is left of the plan (`monthPlanMinor` of the settings)
/// spread evenly over the days left, today included. Counted on Tashkent's calendar month.
struct MonthPlan: Equatable, Sendable {
    enum State: Equatable, Sendable {
        /// «Можно ещё 180 000 сум в день до 31 декабря».
        case within
        /// The month's expenses passed the plan.
        case monthOver
    }

    let state: State
    /// «Потрачено 1 200 000 из 3 000 000 сум».
    let spent: String
    /// «Можно ещё», «План превышен на».
    let lead: String
    /// «180 000 сум».
    let amount: String
    /// «в день до 31 декабря»; over the plan — none.
    let tail: String?
    /// The share of the plan spent, 0…100.
    let bar: Int

    /// The plan in the settings, if any.
    static func planMinor(_ settings: JSONValue?) -> Int? {
        guard case let .object(values)? = settings, case let .number(value)? = values["monthPlanMinor"], value >= 1,
              value <= 1e15 else { return nil }
        return Int(value)
    }

    /// `spentMinor` — the month's expenses in сум, today's in it; `daysLeft` — today included; `lastDay` — «31 декабря».
    static func make(planMinor: Int, spentMinor: Int, daysLeft: Int, lastDay: String) -> MonthPlan {
        let bar = min(100, max(0, Int((Double(spentMinor) * 100 / Double(planMinor)).rounded())))
        let spent = "Потрачено \(MoneyText.bare(minor: spentMinor, currency: "UZS")) из \(money(planMinor))"
        if spentMinor > planMinor {
            return MonthPlan(
                state: .monthOver, spent: spent, lead: "План превышен на", amount: money(spentMinor - planMinor),
                tail: nil, bar: 100
            )
        }
        return MonthPlan(
            state: .within, spent: spent, lead: "Можно ещё",
            amount: money(perDayMinor(planMinor: planMinor, spentMinor: spentMinor, daysLeft: daysLeft)),
            tail: "в день до \(lastDay)", bar: bar
        )
    }

    /// What is left of the plan by the days left, today included: (план − потрачено) / дни, never under zero; a day at
    /// least.
    static func perDayMinor(planMinor: Int, spentMinor: Int, daysLeft: Int) -> Int {
        max(0, planMinor - spentMinor) / max(1, daysLeft)
    }

    /// A suggestion for the plan: the average month of expenses of the last three whole months with any, rounded up
    /// to 100 000 сум; `nil` without history.
    static func suggestion(_ totals: [MonthTotals]) -> Int? {
        let months = totals.filter { $0.expenseMinor > 0 }.prefix(3)
        guard !months.isEmpty else { return nil }
        let average = months.reduce(0) { $0 + $1.expenseMinor } / months.count
        let step = 10_000_000
        return (average + step - 1) / step * step
    }

    private static func money(_ minor: Int) -> String {
        MoneyText.format(minor: minor, currency: "UZS")
    }
}
