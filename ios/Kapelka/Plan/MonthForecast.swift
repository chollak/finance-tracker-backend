import Foundation

/// The balance at the end of the month (roadmap №8, 2026-12): the total of the accounts now, less the month's usual
/// pace of spending for the days left and the regular payments still expected — income to come is not guessed.
struct MonthForecast: Equatable, Sendable {
    /// «К 31 декабря останется ≈ 1 200 000 сум».
    let title: String
    /// «Если тратить, как в декабре, — 120 000 сум в день, и регулярные 450 000 сум. Доходы не учтены».
    let detail: String
    /// The forecast goes under zero.
    let isShort: Bool

    /// Days of the month before a pace is told: in the first days one purchase is the whole month.
    static let minDays = 5

    /// `dayOfMonth` — today's number; `daysInMonth` — the month's; `spentMinor` — expenses this month in сум, today's
    /// in it; `upcomingMinor` — regular payments in сум still expected this month.
    static func make(
        totalMinor: Int, spentMinor: Int, upcomingMinor: Int, dayOfMonth: Int, daysInMonth: Int, monthName: String,
        lastDay: String, firstRecordedDay: Int = 1
    ) -> MonthForecast? {
        // The pace of the days recorded (#927): someone who began on the 11th has not spent nothing for ten days — the
        // same days as «В среднем … в день» of «Обзор» counts
        let recorded = dayOfMonth - min(max(firstRecordedDay, 1), dayOfMonth) + 1
        guard recorded >= minDays, daysInMonth >= dayOfMonth else { return nil }
        let perDay = spentMinor / recorded
        let rest = daysInMonth - dayOfMonth
        let end = totalMinor - perDay * rest - upcomingMinor
        let amount = MoneyText.format(minor: abs(end), currency: "UZS")
        var detail = "Если тратить, как в \(monthName), — \(MoneyText.format(minor: perDay, currency: "UZS")) в день"
        if upcomingMinor > 0 {
            detail += ", и регулярные \(MoneyText.format(minor: upcomingMinor, currency: "UZS"))"
        }
        detail += ". Будущие доходы не учтены."
        let title = end < 0 ? "К \(lastDay) не хватит ≈\u{00A0}\(amount)" : "К \(lastDay) останется ≈\u{00A0}\(amount)"
        return MonthForecast(title: title, detail: detail, isShort: end < 0)
    }
}
