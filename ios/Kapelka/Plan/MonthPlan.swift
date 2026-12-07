import Foundation

/// «Сколько можно тратить сегодня» (roadmap №7, 2026-12): the month's plan of expenses (`monthPlanMinor` of the
/// settings) against what is spent, the regular payments still to come this month (#719) set aside, spread evenly over
/// the days left — as Revolut's daily limit and Дзен-мани's «свободные деньги». Counted on Tashkent's calendar month.
struct MonthPlan: Equatable, Sendable {
    enum State: Equatable, Sendable {
        /// «Можно тратить сегодня 145 000 сум».
        case today
        /// Today over its share; the month still holds.
        case todayOver
        /// The month's expenses passed the plan.
        case monthOver
    }

    let state: State
    /// «Можно тратить сегодня», «Сегодня сверх плана на», «План месяца превышен на».
    let lead: String
    /// «145 000 сум».
    let amount: String
    /// «Потрачено 47% плана · до конца месяца 12 дней»; with regular payments ahead — «…, впереди регулярные 450 000 сум».
    let detail: String
    /// The share of the plan spent, 0…100.
    let bar: Int

    /// The plan in the settings, if any.
    static func planMinor(_ settings: JSONValue?) -> Int? {
        guard case let .object(values)? = settings, case let .number(value)? = values["monthPlanMinor"], value >= 1,
              value <= 1e15 else { return nil }
        return Int(value)
    }

    /// `spentMinor` — the month's expenses in сум, today's in it; `upcomingMinor` — regular payments in сум expected
    /// after today and before the month ends; `daysLeft` — today included.
    static func make(planMinor: Int, spentMinor: Int, spentTodayMinor: Int, upcomingMinor: Int, daysLeft: Int) -> MonthPlan {
        let days = max(1, daysLeft)
        let bar = min(100, max(0, Int((Double(spentMinor) * 100 / Double(planMinor)).rounded())))
        var detail = "Потрачено \(bar)% плана · до конца месяца \(days) \(RussianPlural.form(days, one: "день", few: "дня", many: "дней"))"
        if upcomingMinor > 0 {
            detail += ", впереди регулярные \(money(upcomingMinor))"
        }
        if spentMinor > planMinor {
            return MonthPlan(
                state: .monthOver, lead: "План месяца превышен на", amount: money(spentMinor - planMinor),
                detail: detail, bar: 100
            )
        }
        // Today's share: what the month has left before today, the regular payments set aside, by the days left
        let beforeToday = spentMinor - spentTodayMinor
        let perDay = max(0, planMinor - beforeToday - upcomingMinor) / days
        let left = perDay - spentTodayMinor
        if left >= 0 {
            return MonthPlan(state: .today, lead: "Можно тратить сегодня", amount: money(left), detail: detail, bar: bar)
        }
        return MonthPlan(state: .todayOver, lead: "Сегодня сверх плана на", amount: money(-left), detail: detail, bar: bar)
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
