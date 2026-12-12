import Foundation

/// The analytics screen ready to draw (#656): every string, bar and share worked out from `AnalyticsReport` off the
/// main thread, so the view's `body` only lays them out (`ios/UX.md` «Без лагов»). The words are the Mini App's
/// (`monthOverview.ts`).
struct AnalyticsPage: Equatable, Sendable {
    struct Stepper: Equatable, Sendable {
        /// «Октябрь 2026», «Эта неделя», «2026».
        let title: String
        let canGoBack: Bool
        let canGoForward: Bool
    }

    /// The total, what it is compared with, and one insight (`AnalyticsHero.md`).
    struct Hero: Equatable, Sendable {
        /// «Расходы · 1–14 октября».
        let label: String
        /// «7 684 400», «≈ 16 295 000» — «сум» goes beside it.
        let amount: String
        /// «↑ 10% к 1–14 сентября · на 714 400 сум больше»; none in the first days.
        let compare: String?
        let insight: String?
    }

    /// A row of `CategoryBars.md`: the bar is the share of the largest value of both periods, the tick the period
    /// before on the same scale.
    struct Row: Equatable, Sendable, Identifiable {
        let id: String
        let name: String
        let letter: String
        let color: String
        /// «1 092 000», «≈ 3 795 000».
        let amount: String
        let amountMinor: Int
        /// «14%» of the total.
        let share: String
        /// 0…1.
        let bar: Double
        let tick: Double?
        /// «↑ 40%», «как было», «новое», «пока 60%»; without a comparison the share «28%».
        let meta: String
        let metaIsMuted: Bool
        /// «Кафе: 1 092 000 сум, 14% расходов, на 40% больше, чем за 1–14 сентября».
        let spoken: String
    }

    enum Content: Equatable, Sendable {
        case data(hero: Hero, chart: AnalyticsChartData, legend: String?, rows: [Row], footnote: String)
        /// Nothing of this kind in the period: what to do. `action` — «Записать трату» in the current period.
        case empty(title: String, text: String, action: String?)
    }

    let kind: Record.Kind
    let period: AnalyticsPeriod
    let stepper: Stepper
    let content: Content
}

/// The bars of a chart: a day of a week or a month, a month of a year, every one of the period.
struct AnalyticsChartData: Equatable, Sendable {
    struct Bar: Equatable, Sendable, Identifiable {
        /// The first day of the bar.
        let id: Int
        let date: Date
        let amountMinor: Int
        /// «14 октября», «Октябрь».
        let label: String
        /// «145 000 сум · 3 операции», «нет записей».
        let value: String
    }

    /// «По дням», «По месяцам».
    let title: String
    let bars: [Bar]
    /// The top of the scale: the highest bar of this period.
    let scaleMinor: Int
    /// «В среднем 109 200 сум в день».
    let average: String
    let byMonth: Bool
    /// What VoiceOver says of the chart as a whole.
    let summary: String

    /// The bar of a moment the finger is on: the nearest.
    func bar(near date: Date) -> Bar? {
        bars.min { abs($0.date.timeIntervalSince(date)) < abs($1.date.timeIntervalSince(date)) }
    }
}

extension AnalyticsPage {
    static func make(_ report: AnalyticsReport) -> AnalyticsPage {
        let frame = report.frame
        let words = AnalyticsWords(frame)
        let stepper = Stepper(title: words.title, canGoBack: frame.canGoBack, canGoForward: frame.canGoForward)
        let expenses = report.kind == .expense
        guard report.totalMinor > 0 else {
            let inPeriod = words.inPeriod.prefix(1).uppercased() + words.inPeriod.dropFirst()
            let genitive = AnalyticsWords.genitive(report.kind)
            let content: Content = if frame.isCurrent {
                .empty(
                    title: "\(inPeriod) пока нет \(genitive)",
                    text: expenses
                        ? "Запишите первую трату — аналитика появится сразу\(frame.firstDays == nil ? "" : ", а выводы через неделю")."
                        : "Запишите первый доход — он появится здесь сразу.",
                    action: expenses ? "Записать трату" : "Записать доход"
                )
            } else {
                .empty(title: "\(inPeriod) \(genitive) не было", text: "Выберите другой период стрелками.", action: nil)
            }
            return AnalyticsPage(kind: report.kind, period: frame.period, stepper: stepper, content: content)
        }
        let compared = report.comparable && words.previous != nil
        let hero = Hero(
            label: "\(expenses ? "Расходы" : "Доходы") · \(words.label)",
            amount: AnalyticsWords.approx(report.hasUsd, AnalyticsWords.number(report.totalMinor)),
            compare: compareText(report, words),
            insight: insightText(report, words)
        )
        return AnalyticsPage(
            kind: report.kind,
            period: frame.period,
            stepper: stepper,
            content: .data(
                hero: hero,
                chart: chart(report.buckets, scaleMinor: report.scaleMinor, frame: frame, total: report.totalMinor),
                legend: compared ? words.previous?.legend : nil,
                rows: rows(report, words.previous),
                footnote: footnote(report.usd)
            )
        )
    }

    // MARK: - The hero

    /// From this change on the hero gives the difference in сум instead of the percent.
    static let hugePercent = 1000

    /// The line under the total.
    private static func compareText(_ report: AnalyticsReport, _ words: AnalyticsWords) -> String? {
        if report.comparable, let previous = words.previous, let change = report.change,
           let previousTotal = report.previousTotalMinor {
            // Income of a period not over is set against the whole one before and never «falls»
            if report.kind == .income && report.frame.isCurrent {
                return "За \(previous.whole) — \(AnalyticsWords.som(previousTotal))"
            }
            if change.diffMinor == 0 { return "Столько же, \(previous.like)" }
            // «↑ 25143%» says nothing when the period before was nearly empty: the sum alone (#886)
            if (change.percent ?? 0) >= hugePercent {
                return "\(AnalyticsWords.diff(change.diffMinor)), \(previous.than)"
            }
            let head = switch change.kind {
            case .up: "\(AnalyticsWords.arrow(up: true, change.percent ?? 0)) \(previous.to)"
            case .down: "\(AnalyticsWords.arrow(up: false, change.percent ?? 0)) \(previous.to)"
            default: "Почти \(previous.like)"
            }
            return "\(head) · \(AnalyticsWords.diff(change.diffMinor))"
        }
        if report.frame.compared == nil && report.frame.firstDays == nil {
            let first = switch report.frame.period.span {
            case .week: "Первая неделя"
            case .month: "Первый месяц"
            case .year: "Первый год"
            }
            return "\(first) учёта — сравнивать пока не с чем"
        }
        return nil
    }

    /// «Кафе: на 312 000 сум больше, чем за 1–14 сентября» — the one insight the rules chose.
    private static func insightText(_ report: AnalyticsReport, _ words: AnalyticsWords) -> String? {
        switch report.insight {
        case nil:
            return nil
        case let .change(name, up, diff):
            let text = AnalyticsWords.diff(up ? diff : -diff)
            return words.previous.map { "\(name): \(text), \($0.than)" } ?? "\(name): \(text)"
        case let .new(name, amount):
            let text = "\(name): \(AnalyticsWords.som(amount))"
            return words.previous.map { "\(text) — \($0.inside) не было" } ?? text
        case let .largest(name, share):
            // The name as the list below writes it: lowercased it read as another category (UI/UX audit 2026-12)
            return "Больше всего — «\(name)»: \(share)% \(AnalyticsWords.genitive(report.kind))"
        case let .tooEarly(days, left):
            let text = "Пока записи за \(days) \(AnalyticsWords.plural(days, "день", "дня", "дней")) — выводы через "
                + "\(left) \(AnalyticsWords.plural(left, "день", "дня", "дней"))"
            // Recording began this month: there is no month before to compare with until the next one
            let frame = report.frame
            guard frame.period.span == .month, frame.isCurrent, frame.first == frame.period else { return text }
            let next = DayNumber.parts(frame.period.shifted(1).from).month
            return "\(text), сравнение в \(AnalyticsWords.monthPrepositional[next - 1])"
        }
    }

    /// Only what the numbers cannot say: how dollars were counted. Empty without dollars — the rows open their
    /// category as every list's rows do, no line needs to say so (#886: less text).
    private static func footnote(_ usd: AnalyticsReport.Usd) -> String {
        guard usd.present else { return "" }
        guard !usd.missingRate, let rate = usd.rateMinor else { return "Доллары не вошли: курса пока нет." }
        let by = usd.source == "own" ? "по вашему курсу" : "по курсу ЦБ"
        return "Доллары пересчитаны \(by): 1 USD = \(AnalyticsWords.som(rate))."
    }

    // MARK: - The rows

    private static func rows(_ report: AnalyticsReport, _ previous: AnalyticsWords.Previous?) -> [Row] {
        let compared = report.comparable && previous != nil
        let scale = max(1, report.rows.map { max($0.amountMinor, compared ? $0.previousMinor ?? 0 : 0) }.max() ?? 1)
        let genitive = AnalyticsWords.genitive(report.kind)
        return report.rows.map { row in
            let change = compared ? row.change : nil
            let partial = change?.kind == .soFar || change?.kind == .notYet
            let share = "\(row.sharePercent)%"
            let said = "\(row.category.name): \(AnalyticsWords.approx(row.hasUsd, AnalyticsWords.som(row.amountMinor))), \(share) \(genitive)"
            let changeSaid = change.flatMap { change in previous.map { ", " + changeWords(change, $0) } } ?? ""
            return Row(
                id: row.id,
                name: row.category.name,
                letter: String(row.category.name.prefix(1)).uppercased(),
                color: row.category.color,
                amount: AnalyticsWords.approx(row.hasUsd, AnalyticsWords.signed(row.amountMinor)),
                amountMinor: row.amountMinor,
                share: share,
                bar: row.amountMinor > 0 ? max(0.02, Double(row.amountMinor) / Double(scale)) : 0,
                tick: compared && (row.previousMinor ?? 0) > 0 ? Double(row.previousMinor ?? 0) / Double(scale) : nil,
                meta: change.map(changeMeta) ?? share,
                metaIsMuted: change == nil || partial,
                spoken: said + changeSaid
            )
        }
    }

    /// The change of a row in its column.
    static func changeMeta(_ change: AnalyticsReport.Change) -> String {
        switch change.kind {
        case .up: AnalyticsWords.arrow(up: true, change.percent ?? 0)
        case .down: AnalyticsWords.arrow(up: false, change.percent ?? 0)
        case .same: "как было"
        case .new: "новое"
        case .soFar: "пока \(change.percent ?? 0)%"
        case .notYet: "пока нет"
        }
    }

    /// The change in words, for VoiceOver: «на 40% больше, чем за 1–14 сентября».
    static func changeWords(_ change: AnalyticsReport.Change, _ previous: AnalyticsWords.Previous) -> String {
        switch change.kind {
        case .up:
            (change.percent ?? 0) >= AnalyticsWords.timesFromPercent
                ? "\(AnalyticsWords.times(change.percent ?? 0)) больше, \(previous.than)"
                : "на \(change.percent ?? 0)% больше, \(previous.than)"
        case .down: "на \(change.percent ?? 0)% меньше, \(previous.than)"
        case .same: "столько же, \(previous.like)"
        case .new: "\(previous.inside) не было"
        case .soFar: "пока \(change.percent ?? 0)% от суммы за \(previous.whole)"
        case .notYet: "пока нет, за \(previous.whole) — \(AnalyticsWords.som(-change.diffMinor))"
        }
    }

    // MARK: - The chart

    static func chart(
        _ buckets: [AnalyticsReport.Bucket], scaleMinor: Int, frame: AnalyticsFrame, total: Int
    ) -> AnalyticsChartData {
        let byMonth = frame.period.span == .year
        let thisYear = DayNumber.parts(frame.today).year
        let bars = buckets.map { bucket in
            let label = byMonth
                ? AnalyticsWords.monthNominative[DayNumber.parts(bucket.id).month - 1].capitalized
                : AnalyticsWords.range(bucket.id, bucket.id, thisYear: thisYear)
            let value = bucket.count == 0
                ? "нет записей"
                : "\(AnalyticsWords.som(bucket.amountMinor)) · \(bucket.count) \(AnalyticsWords.plural(bucket.count, "операция", "операции", "операций"))"
            return AnalyticsChartData.Bar(
                id: bucket.id, date: DayNumber.chartDate(bucket.id), amountMinor: bucket.amountMinor, label: label, value: value
            )
        }
        // The average of the days (months) of recording gone by: neither the rest of the current period nor the time
        // before the first record — the Mini App shows no average, so the server sets no rule for it
        let lastDay = frame.isCurrent ? frame.today : frame.period.to
        let firstDay = max(frame.period.from, frame.firstDay ?? frame.period.from)
        let elapsed = byMonth
            ? buckets.filter { $0.id <= lastDay && $0.to >= firstDay }.count
            : max(1, min(lastDay, frame.period.to) - firstDay + 1)
        let average = AnalyticsWords.som(total / max(1, elapsed))
        let peak = buckets.max { $0.amountMinor < $1.amountMinor }
        let peakLabel = peak.flatMap { peak in bars.first { $0.id == peak.id }?.label } ?? ""
        return AnalyticsChartData(
            title: byMonth ? "По месяцам" : "По дням",
            bars: bars,
            scaleMinor: max(scaleMinor, 1),
            average: "В среднем \(average) в \(byMonth ? "месяц" : "день")",
            byMonth: byMonth,
            summary: "Больше всего — \(peakLabel): \(AnalyticsWords.som(peak?.amountMinor ?? 0))"
        )
    }
}
