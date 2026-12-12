import Foundation

/// «Обзор» of a period at a glance (#933): how much came in, how much went out and what is left, the periods side by
/// side, then where the money went and where it came from. Both kinds on one page — the switch «Расходы / Доходы» hid
/// the one answer people look for first (Shukur 2026-12-11: «посмотрел — ничего не понял»), the way Copilot's and
/// Monarch's cash flow put income, spending and the difference on top.
struct AnalyticsOverview: Equatable, Sendable {
    /// The three numbers on top.
    struct Summary: Equatable, Sendable {
        /// «1–11 декабря», «ноябрь», «2025 год».
        let label: String
        /// «4 890 385», «≈ 4 890 385» — «сум» goes beside it.
        let income: String
        let incomeMinor: Int
        let expense: String
        let expenseMinor: Int
        /// «Осталось», «Ушло больше, чем пришло».
        let netTitle: String
        /// «10 846 359» without a sign: the title says which way.
        let net: String
        let netIsNegative: Bool
        /// «39% пришедшего»: what is left of the income.
        let netShare: String?
        /// Income of a period still going against the whole one before: «В ноябре — 28 406 816 сум».
        let incomeNote: String?
        /// «Ушло на 12% больше, чем за 1–11 ноября».
        let compare: String?
        let spoken: String
    }

    /// A period of «По месяцам» (неделям, годам): what came in and went out, side by side.
    struct Column: Equatable, Sendable, Identifiable {
        /// The first day.
        var id: Int { period.from }
        let period: AnalyticsPeriod
        /// «Сен», «2 дек», «2026».
        let label: String
        let incomeMinor: Int
        let expenseMinor: Int
        let isSelected: Bool
        /// «Сентябрь: пришло 27 459 009 сум, ушло 14 109 100 сум».
        let spoken: String
    }

    struct History: Equatable, Sendable {
        /// «По месяцам», «По неделям», «По годам».
        let title: String
        let columns: [Column]
        /// The highest bar of the columns: both kinds on one scale.
        let scaleMinor: Int
    }

    let period: AnalyticsPeriod
    let stepper: AnalyticsPage.Stepper
    /// Nothing came in and nothing went out: `nil`, and `empty` says why.
    let summary: Summary?
    let empty: Empty?
    /// None with a single period of records: nothing to set side by side.
    let history: History?
    /// «На что ушло», «По дням»: the page of expenses.
    let expenses: AnalyticsPage
    /// «Откуда пришло»: the page of income.
    let income: AnalyticsPage

    struct Empty: Equatable, Sendable {
        let title: String
        let text: String
        /// «Записать трату» in the current period.
        let action: String?
    }

    /// The periods of «По месяцам».
    static let historyCount = 6
}

extension AnalyticsOverview {
    static func make(
        _ book: AnalyticsBook, expenses: AnalyticsReport, income: AnalyticsReport
    ) -> AnalyticsOverview {
        let frame = expenses.frame
        let words = AnalyticsWords(frame)
        let expensePage = AnalyticsPage.make(expenses)
        let incomePage = AnalyticsPage.make(income)
        let history = Self.history(book, frame: frame)
        guard expenses.totalMinor > 0 || income.totalMinor > 0 else {
            let inPeriod = words.inPeriod.prefix(1).uppercased() + words.inPeriod.dropFirst()
            let empty = frame.isCurrent
                ? Empty(title: "\(inPeriod) пока нет записей", text: "Запишите первую трату — обзор появится сразу.",
                        action: "Записать трату")
                : Empty(title: "\(inPeriod) записей не было", text: "Выберите другой период стрелками.", action: nil)
            return AnalyticsOverview(
                period: frame.period, stepper: expensePage.stepper, summary: nil, empty: empty, history: history,
                expenses: expensePage, income: incomePage
            )
        }
        return AnalyticsOverview(
            period: frame.period,
            stepper: expensePage.stepper,
            summary: summary(expenses: expenses, income: income, words: words),
            empty: nil,
            history: history,
            expenses: expensePage,
            income: incomePage
        )
    }

    // MARK: - The summary

    private static func summary(expenses: AnalyticsReport, income: AnalyticsReport, words: AnalyticsWords) -> Summary {
        let net = income.totalMinor - expenses.totalMinor
        let approx = expenses.hasUsd || income.hasUsd
        let netShare: String? = if net > 0, income.totalMinor > 0 {
            "\(min(100, Int((Double(net) / Double(income.totalMinor) * 100).rounded())))% пришедшего"
        } else {
            nil
        }
        let incomeNote = Self.incomeNote(income)
        let compare = Self.compare(expenses, words)
        let netTitle = net < 0 ? "Ушло больше, чем пришло" : "Осталось"
        let incomeText = AnalyticsWords.approx(income.hasUsd, AnalyticsWords.number(income.totalMinor))
        let expenseText = AnalyticsWords.approx(expenses.hasUsd, AnalyticsWords.number(expenses.totalMinor))
        let netText = AnalyticsWords.approx(approx, AnalyticsWords.number(net))
        let spoken = [
            "За \(words.label): пришло \(incomeText) сум, ушло \(expenseText) сум",
            net < 0 ? "ушло больше, чем пришло, на \(netText) сум" : "осталось \(netText) сум",
            compare,
        ].compactMap { $0 }.joined(separator: ", ")
        return Summary(
            label: words.label,
            income: incomeText,
            incomeMinor: income.totalMinor,
            expense: expenseText,
            expenseMinor: expenses.totalMinor,
            netTitle: netTitle,
            net: netText,
            netIsNegative: net < 0,
            netShare: netShare,
            incomeNote: incomeNote,
            compare: compare,
            spoken: spoken
        )
    }

    /// A period still going may not have had its salary yet: what came in the whole period before.
    private static func incomeNote(_ income: AnalyticsReport) -> String? {
        guard income.frame.isCurrent, let previous = income.previousTotalMinor, previous > income.totalMinor,
              let compared = income.frame.compared else { return nil }
        let inside = AnalyticsWords(income.frame).previous?.inside ?? ""
        guard compared.isWhole, !inside.isEmpty else { return nil }
        return "\(inside.prefix(1).uppercased())\(inside.dropFirst()) — \(AnalyticsWords.som(previous))"
    }

    /// The expenses against the period before, in words: «Ушло на 12% больше, чем за 1–11 ноября».
    private static func compare(_ expenses: AnalyticsReport, _ words: AnalyticsWords) -> String? {
        guard expenses.comparable, let previous = words.previous, let change = expenses.change else { return nil }
        if change.diffMinor == 0 { return "Ушло столько же, \(previous.like)" }
        let more = change.diffMinor > 0
        // «на 25143%» says nothing after a nearly empty period: the sum instead (#886)
        if (change.percent ?? 0) >= AnalyticsPage.hugePercent || change.percent == nil {
            return "Ушло \(AnalyticsWords.diff(change.diffMinor)), \(previous.than)"
        }
        switch change.kind {
        case .same: return "Ушло почти столько же, \(previous.like)"
        case .up where (change.percent ?? 0) >= AnalyticsWords.timesFromPercent:
            return "Ушло \(AnalyticsWords.times(change.percent ?? 0)) больше, \(previous.than)"
        default: return "Ушло на \(change.percent ?? 0)% \(more ? "больше" : "меньше"), \(previous.than)"
        }
    }

    // MARK: - The periods side by side

    /// Up to six periods ending with the current one — or with the one shown, when it is further back — no earlier
    /// than the first record's.
    static func history(_ book: AnalyticsBook, frame: AnalyticsFrame) -> History? {
        let span = frame.period.span
        let current = frame.current
        let back = Self.historyCount - 1
        let windowStart = current.shifted(-back)
        let last = frame.period.from < windowStart.from ? frame.period.shifted(back) : current
        var periods: [AnalyticsPeriod] = []
        for step in (0...back).reversed() {
            let period = last.shifted(-step)
            guard period.from >= frame.first.from, period.from <= current.from else { continue }
            periods.append(period)
        }
        guard periods.count > 1 else { return nil }
        let thisYear = DayNumber.parts(frame.today).year
        let columns = periods.map { period in
            let totals = AnalyticsReport.flow(book, from: period.from, to: period.to)
            let name = Self.name(period, thisYear: thisYear)
            return Column(
                period: period,
                label: Self.label(period),
                incomeMinor: totals.income,
                expenseMinor: totals.expense,
                isSelected: period == frame.period,
                spoken: "\(name): пришло \(AnalyticsWords.som(totals.income)), ушло \(AnalyticsWords.som(totals.expense))"
            )
        }
        let title = switch span {
        case .week: "По неделям"
        case .month: "По месяцам"
        case .year: "По годам"
        }
        return History(
            title: title, columns: columns,
            scaleMinor: max(1, columns.map { max($0.incomeMinor, $0.expenseMinor) }.max() ?? 1)
        )
    }

    /// «Сен», «2 дек», «2026».
    static func label(_ period: AnalyticsPeriod) -> String {
        let (year, month, day) = DayNumber.parts(period.from)
        switch period.span {
        case .month: return monthShort[month - 1]
        case .week: return "\(day)\u{00A0}\(monthShort[month - 1].lowercased())"
        case .year: return "\(year)"
        }
    }

    /// What VoiceOver says of a column: «Сентябрь», «Неделя с 2 декабря», «2026 год».
    private static func name(_ period: AnalyticsPeriod, thisYear: Int) -> String {
        let (year, month, _) = DayNumber.parts(period.from)
        switch period.span {
        case .month:
            return AnalyticsWords.monthNominative[month - 1].capitalized + (year == thisYear ? "" : " \(year)")
        case .week:
            return "Неделя \(AnalyticsWords.range(period.from, period.to, thisYear: thisYear))"
        case .year:
            return "\(year) год"
        }
    }

    static let monthShort = ["Янв", "Фев", "Мар", "Апр", "Май", "Июн", "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек"]
}

extension AnalyticsReport {
    /// What came in and went out from `from` to `to`, by the rules of the totals: one pass.
    static func flow(_ book: AnalyticsBook, from: Int, to: Int) -> (income: Int, expense: Int) {
        var income = 0
        var expense = 0
        for place in book.range(from: from, to: to) {
            let entry = book.entries[place]
            guard let minor = entry.minor, !entry.needsReview else { continue }
            switch entry.counts {
            case .income?: income += minor
            case .expense?: expense += minor
            case nil: continue
            }
        }
        return (income, expense)
    }
}
