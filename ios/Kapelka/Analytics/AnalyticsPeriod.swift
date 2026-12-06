import Foundation

/// Week, month or year, as Apple Card shows them (#656, `ios/UX.md` «Аналитика»).
enum AnalyticsSpan: String, CaseIterable, Hashable, Sendable {
    case week, month, year

    var title: String {
        switch self {
        case .week: "Неделя"
        case .month: "Месяц"
        case .year: "Год"
        }
    }
}

/// A calendar week (Monday to Sunday), month or year: its first and last day, both inclusive.
struct AnalyticsPeriod: Hashable, Sendable {
    let span: AnalyticsSpan
    let from: Int
    let to: Int

    /// The period of this span with the day in it.
    static func containing(_ day: Int, span: AnalyticsSpan) -> AnalyticsPeriod {
        switch span {
        case .week:
            let monday = day - DayNumber.weekday(day)
            return AnalyticsPeriod(span: .week, from: monday, to: monday + 6)
        case .month:
            let (year, month, _) = DayNumber.parts(day)
            return Self.month(year: year, month: month)
        case .year:
            let year = DayNumber.parts(day).year
            return AnalyticsPeriod(
                span: .year, from: DayNumber.from(year: year, month: 1, day: 1), to: DayNumber.from(year: year, month: 12, day: 31)
            )
        }
    }

    static func month(year: Int, month: Int) -> AnalyticsPeriod {
        AnalyticsPeriod(
            span: .month, from: DayNumber.from(year: year, month: month, day: 1),
            to: DayNumber.from(year: year, month: month, day: DayNumber.daysIn(year: year, month: month))
        )
    }

    /// The period `delta` periods later (earlier for a negative one).
    func shifted(_ delta: Int) -> AnalyticsPeriod {
        switch span {
        case .week:
            return AnalyticsPeriod(span: .week, from: from + 7 * delta, to: to + 7 * delta)
        case .month:
            let (year, month, _) = DayNumber.parts(from)
            let index = year * 12 + month - 1 + delta
            return Self.month(year: Int((Double(index) / 12).rounded(.down)), month: ((index % 12) + 12) % 12 + 1)
        case .year:
            let year = DayNumber.parts(from).year + delta
            return Self.containing(DayNumber.from(year: year, month: 1, day: 1), span: .year)
        }
    }

    func contains(_ day: Int) -> Bool {
        day >= from && day <= to
    }

    /// `YYYY-MM` of a month.
    var monthKey: String { String(DayNumber.text(from).prefix(7)) }
}

/// What a period is compared with: the period before — up to the same day of it while the period is still going, for
/// expenses (`analyticsPeriods` of the server: «1–14 октября» against «1–14 сентября»); income of an unfinished period
/// against the whole one before, which it never «falls» below.
struct AnalyticsCompared: Hashable, Sendable {
    let from: Int
    let to: Int
    /// The whole period before.
    let whole: AnalyticsPeriod

    var isWhole: Bool { to == whole.to }
}

/// The period shown with what it is compared with and the first days of recording — the frame of `GET /api/analytics`
/// (`readAnalyticsFrame`), for a week and a year too.
struct AnalyticsFrame: Hashable, Sendable {
    let period: AnalyticsPeriod
    let today: Int
    /// The period with the first record in it: the stepper goes back no further.
    let first: AnalyticsPeriod
    let compared: AnalyticsCompared?
    /// Days of recording, the first record's day and today included; 0 before the first record.
    let trackingDays: Int
    /// The day of the first record; `nil` before any.
    let firstDay: Int?

    /// The period is still going: never whole (its records are the whole period, a record dated later counts in it).
    var isCurrent: Bool { period.contains(today) }
    var current: AnalyticsPeriod { .containing(today, span: period.span) }
    var canGoBack: Bool { period.from > first.from }
    var canGoForward: Bool { period.to < today }

    /// The first 7 days of recording: no comparison, no insight but «выводы через 4 дня» (`ANALYTICS_RULES.firstDays`).
    static let firstDaysRule = 7

    var firstDays: (days: Int, daysLeft: Int)? {
        trackingDays >= Self.firstDaysRule ? nil : (trackingDays, Self.firstDaysRule - trackingDays)
    }

    init(period: AnalyticsPeriod, today: Int, firstDay: Int?, kind: Record.Kind) {
        self.period = period
        self.today = today
        // A first record dated later than today makes the current period the first, as `firstMonth` of the server
        first = .containing(min(firstDay ?? today, today), span: period.span)
        trackingDays = firstDay.map { max(0, today - $0 + 1) } ?? 0
        self.firstDay = firstDay
        let before = period.shifted(-1)
        guard before.from >= first.from else {
            compared = nil
            return
        }
        let to = period.contains(today) && kind == .expense ? min(before.from + (today - period.from), before.to) : before.to
        compared = AnalyticsCompared(from: before.from, to: to, whole: before)
    }
}
