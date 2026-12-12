import Foundation

/// The words of analytics (#656), as the Mini App writes them (`periodWords.ts`, `monthOverview.ts`): the current month
/// is «1–14 октября» by today, a past one «сентябрь»; what it is compared with — the same days of the month before
/// («к 1–14 сентября», «чем за 1–14 сентября») or the whole month before («к сентябрю», «чем в сентябре»). A week and a
/// year are named the same way.
struct AnalyticsWords: Equatable, Sendable {
    /// The forms of the period compared with.
    struct Previous: Equatable, Sendable {
        /// «к 1–14 сентября», «к сентябрю».
        let to: String
        /// «чем за 1–14 сентября», «чем в сентябре».
        let than: String
        /// «в те же дни сентября», «в сентябре».
        let inside: String
        /// «как за 1–14 сентября», «как в сентябре».
        let like: String
        /// The legend of the tick: «было за 1–14 сентября», «было в сентябре».
        let legend: String
        /// «весь сентябрь»: income of a period not over is set against it.
        let whole: String
    }

    /// «1–14 октября», «сентябрь», «24–30 ноября», «2025 год».
    let label: String
    /// «в октябре», «на этой неделе», «в 2026 году».
    let inPeriod: String
    /// The stepper: «Октябрь 2026», «24–30 ноября», «2026».
    let title: String
    let previous: Previous?

    init(_ frame: AnalyticsFrame) {
        let period = frame.period
        let thisYear = DayNumber.parts(frame.today).year
        let (year, month, _) = DayNumber.parts(period.from)
        let current = frame.isCurrent
        switch period.span {
        case .month:
            label = current
                ? Self.range(period.from, frame.today, thisYear: thisYear)
                : Self.monthNominative[month - 1] + (year == thisYear ? "" : " \(year)")
            inPeriod = "в \(Self.monthPrepositional[month - 1])" + (year == thisYear ? "" : " \(year)")
            title = "\(Self.monthNominative[month - 1].capitalized) \(year)"
        case .week:
            label = Self.range(period.from, current ? frame.today : period.to, thisYear: thisYear)
            inPeriod = current ? "на этой неделе" : "за неделю \(Self.range(period.from, period.to, thisYear: thisYear))"
            title = current ? "Эта неделя" : Self.range(period.from, period.to, thisYear: thisYear)
        case .year:
            label = current ? Self.range(period.from, frame.today, thisYear: thisYear) : "\(year) год"
            inPeriod = "в \(year) году"
            title = "\(year)"
        }
        previous = frame.compared.map { Self.previous($0, thisYear: thisYear) }
    }

    private static func previous(_ compared: AnalyticsCompared, thisYear: Int) -> Previous {
        let whole = compared.whole
        let (year, month, _) = DayNumber.parts(whole.from)
        let wholeName: String
        let inWhole: String
        let toWhole: String
        let sameDays: String
        switch whole.span {
        case .month:
            let suffix = year == thisYear ? "" : " \(year)"
            wholeName = "весь \(monthNominative[month - 1])\(suffix)"
            inWhole = "в \(monthPrepositional[month - 1])\(suffix)"
            toWhole = "к \(monthDative[month - 1])\(suffix)"
            sameDays = "в те же дни \(monthGenitive[month - 1])"
        case .week:
            let days = range(whole.from, whole.to, thisYear: thisYear)
            wholeName = "всю неделю \(days)"
            inWhole = "за неделю \(days)"
            toWhole = "к неделе \(days)"
            sameDays = "в те же дни недели до этого"
        case .year:
            wholeName = "весь \(year) год"
            inWhole = "в \(year) году"
            toWhole = "к \(year) году"
            sameDays = "в те же дни \(year) года"
        }
        guard !compared.isWhole else {
            return Previous(
                to: toWhole, than: "чем \(inWhole)", inside: inWhole, like: "как \(inWhole)", legend: "было \(inWhole)", whole: wholeName
            )
        }
        let days = range(compared.from, compared.to, thisYear: thisYear)
        return Previous(
            to: "к \(days)", than: "чем за \(days)", inside: sameDays, like: "как за \(days)", legend: "было за \(days)",
            whole: wholeName
        )
    }

    // MARK: - Days

    /// «14 октября», «1–14 октября», «28 ноября – 4 декабря»; another year with it: «28 декабря 2025 – 3 января 2026».
    static func range(_ from: Int, _ to: Int, thisYear: Int) -> String {
        let start = DayNumber.parts(from)
        let end = DayNumber.parts(to)
        let endYear = end.year == thisYear ? "" : " \(end.year)"
        if from == to {
            return "\(start.day)\u{00A0}\(monthGenitive[start.month - 1])\(endYear)"
        }
        if start.year == end.year && start.month == end.month {
            return "\(start.day)–\u{2060}\(end.day)\u{00A0}\(monthGenitive[end.month - 1])\(endYear)"
        }
        let startYear = start.year == end.year ? "" : " \(start.year)"
        return "\(start.day)\u{00A0}\(monthGenitive[start.month - 1])\(startYear) – "
            + "\(end.day)\u{00A0}\(monthGenitive[end.month - 1])\(endYear)"
    }

    /// «Сегодня, 14 октября», «Вчера, 13 октября», «Воскресенье, 11 октября»: the days of a category's operations.
    static func dayTitle(_ day: Int, today: Int) -> String {
        let thisYear = DayNumber.parts(today).year
        let date = range(day, day, thisYear: thisYear)
        if day == today { return "Сегодня, \(date)" }
        if day == today - 1 { return "Вчера, \(date)" }
        return "\(weekdays[DayNumber.weekday(day)]), \(date)"
    }

    static let weekdays = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"]
    static let monthNominative = HomeWords.monthNominative
    static let monthPrepositional = HomeWords.monthPrepositional
    /// «14 октября».
    static let monthGenitive = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября",
                                "октября", "ноября", "декабря"]
    /// «к октябрю».
    static let monthDative = ["январю", "февралю", "марту", "апрелю", "маю", "июню", "июлю", "августу", "сентябрю",
                              "октябрю", "ноябрю", "декабрю"]

    // MARK: - Numbers

    /// «расходов», «доходов»: «14% расходов».
    static func genitive(_ kind: Record.Kind) -> String {
        kind == .income ? "доходов" : "расходов"
    }

    /// An amount in сум without a sign: «714 400 сум».
    static func som(_ minor: Int) -> String {
        MoneyText.format(minor: abs(minor), currency: "UZS")
    }

    /// «7 684 400» — without the sign and the unit.
    static func number(_ minor: Int) -> String {
        HomeSummary.number(abs(minor))
    }

    /// «7 684 400», «−80 000»: a category refunds made negative (#934) keeps its minus.
    static func signed(_ minor: Int) -> String {
        minor < 0 ? "\(MoneyText.minus)\(number(minor))" : number(minor)
    }

    /// «≈ 3 795 000»: converted dollars are inside.
    static func approx(_ hasUsd: Bool, _ text: String) -> String {
        hasUsd ? "≈\u{00A0}\(text)" : text
    }

    /// «на 714 400 сум больше», «на 90 000 сум меньше».
    static func diff(_ minor: Int) -> String {
        "на \(som(minor)) \(minor >= 0 ? "больше" : "меньше")"
    }

    /// From this growth on a change reads in times, not percents (#970): «↑ 1442%» looked like a mistake.
    static let timesFromPercent = 200

    /// «↑ 40%», «↓ 15%»; from +200% — «↑ в 15 раз» (#970).
    static func arrow(up: Bool, _ percent: Int) -> String {
        up && percent >= timesFromPercent ? "↑ \(times(percent))" : "\(up ? "↑" : "↓") \(percent)%"
    }

    /// «в 3 раза», «в 3,5 раза», «в 15 раз», «в 22 раза»: growth of `percent` (≥ 200) as a ratio, whole from 10.
    static func times(_ percent: Int) -> String {
        let ratio = 1 + Double(percent) / 100
        let rounded = ratio >= 10 ? ratio.rounded() : (ratio * 10).rounded() / 10
        if rounded != rounded.rounded() {
            return "в \(String(format: "%.1f", rounded).replacingOccurrences(of: ".", with: ",")) раза"
        }
        let whole = Int(rounded)
        let tens = whole % 100
        let ones = whole % 10
        return "в \(whole) \((2...4).contains(ones) && !(12...14).contains(tens) ? "раза" : "раз")"
    }

    /// The button under the first rows of «По категориям» (#814): «Все 4 категории», «Все 12 категорий».
    static func allCategories(_ count: Int) -> String {
        "Все \(count) \(plural(count, "категория", "категории", "категорий"))"
    }

    /// «1 день», «3 дня», «5 дней».
    static func plural(_ count: Int, _ one: String, _ few: String, _ many: String) -> String {
        let tens = count % 100
        let ones = count % 10
        if ones == 1 && tens != 11 { return one }
        if (2...4).contains(ones) && (tens < 12 || tens > 14) { return few }
        return many
    }
}
