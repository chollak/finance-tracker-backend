import Foundation

/// Where the money of a period went (#656): the numbers of `GET /api/analytics` (FT-120, `buildMonthAnalytics`) counted
/// from the copy on the phone — the total against a fair period before, the categories with shares adding up to 100%
/// and their changes, one insight chosen by the server's rules — and the bars of the chart. A month gives what the
/// server gives (`AnalyticsCasesTests` hold it to the shared examples); a week and a year follow the same rules.
struct AnalyticsReport: Equatable, Sendable {
    /// Against the period before: «↑ 40%», «↓ 15%», «как было», «новое»; income of a period not over never falls —
    /// «пока 60%», «пока нет» (`AnalyticsChange`).
    struct Change: Equatable, Sendable {
        enum Kind: Equatable, Sendable {
            case up, down, same, new, soFar, notYet
        }

        let kind: Kind
        /// Whole percent: the change for up/down/same, the share of the period before for soFar/notYet; nil for new.
        let percent: Int?
        /// This period minus the one before.
        let diffMinor: Int
    }

    struct Row: Equatable, Sendable, Identifiable {
        let category: AnalyticsBook.Category
        let amountMinor: Int
        let count: Int
        /// Whole percent of the total; the rows add up to exactly 100.
        let sharePercent: Int
        /// Converted dollars are inside: «≈».
        let hasUsd: Bool
        /// The period before; nil without a comparison.
        let previousMinor: Int?
        let previousCount: Int?
        let change: Change?

        var id: String { category.key }
    }

    /// The one line under the total (`AnalyticsInsight`).
    enum Insight: Equatable, Sendable {
        /// «Кафе: на 312 000 сум больше, чем за 1–14 сентября».
        case change(name: String, up: Bool, diffMinor: Int)
        /// «Подарки: 500 000 сум — в сентябре не было».
        case new(name: String, amountMinor: Int)
        /// «Больше всего — «Продукты»: 29% расходов».
        case largest(name: String, sharePercent: Int)
        /// «Пока записи за 3 дня — выводы через 4 дня».
        case tooEarly(days: Int, daysLeft: Int)
    }

    /// Dollars among the numbers shown (`AnalyticsUsd`).
    struct Usd: Equatable, Sendable {
        let present: Bool
        let missingRate: Bool
        let rateMinor: Int?
        let source: String?
    }

    /// A bar: a day of a week or a month, a month of a year.
    struct Bucket: Equatable, Sendable, Identifiable {
        /// The first day.
        let id: Int
        let to: Int
        let amountMinor: Int
        let count: Int
    }

    let kind: Record.Kind
    let frame: AnalyticsFrame
    /// There is a period before with something in it, and the first days of recording are over.
    let comparable: Bool
    let totalMinor: Int
    let hasUsd: Bool
    let previousTotalMinor: Int?
    let change: Change?
    let rows: [Row]
    let insight: Insight?
    let usd: Usd
    let buckets: [Bucket]
    /// The highest bar of this period: the scale fits the bars on screen (`ios/UX.md` «Аналитика»). The period before
    /// is not drawn, and its highest bar — a month's rent — left a quiet week an empty chart (UX audit 2026-12-06).
    let scaleMinor: Int

    /// The operations of an expense category take part in the insight from this many in both periods.
    static let minOperations = 3
}

extension AnalyticsReport {
    /// The sums of a stretch of days for one kind: the total, each category, each bucket.
    private struct Sums {
        var total = 0
        var hasUsd = false
        var usdPresent = false
        var amounts: [Int: Int] = [:]
        var counts: [Int: Int] = [:]
        var usd: Set<Int> = []
    }

    static func make(_ book: AnalyticsBook, kind: Record.Kind, period: AnalyticsPeriod, today: Int) -> AnalyticsReport {
        let frame = AnalyticsFrame(period: period, today: today, firstDay: book.firstDay, kind: kind)
        let now = sums(book, kind: kind, from: period.from, to: period.to)
        let before = frame.compared.map { sums(book, kind: kind, from: $0.from, to: $0.to) }

        let previousTotal = before?.total ?? 0
        let comparable = frame.firstDays == nil && frame.compared != nil && previousTotal > 0
        let soFar = kind == .income && frame.isCurrent

        let current = now.amounts.keys.map { (index: $0, category: book.categories[$0], amount: now.amounts[$0] ?? 0) }
            .sorted { byAmount(($0.amount, $0.category.name), ($1.amount, $1.category.name)) }
        let shares = sharesOf(current.map(\.amount))
        var rows: [Row] = current.enumerated().map { place, entry in
            let previousMinor = comparable ? before?.amounts[entry.index] ?? 0 : nil
            return Row(
                category: entry.category, amountMinor: entry.amount, count: now.counts[entry.index] ?? 0,
                sharePercent: shares[place], hasUsd: now.usd.contains(entry.index), previousMinor: previousMinor,
                previousCount: comparable ? before?.counts[entry.index] ?? 0 : nil,
                // A category of refunds alone (#934, «Возврат») is below zero: nothing to compare (#948)
                change: entry.amount <= 0 ? nil : previousMinor.map { changeOf(entry.amount, $0, soFar: soFar) }
            )
        }
        // Categories only of the period before go last, the larger first
        if comparable, let before {
            // Only spending that is gone: refunds alone last time are no «0 · новое» now (#948)
            let onlyBefore = before.amounts.keys.filter { now.amounts[$0] == nil && (before.amounts[$0] ?? 0) > 0 }
                .map { (index: $0, category: book.categories[$0], amount: before.amounts[$0] ?? 0) }
                .sorted { byAmount(($0.amount, $0.category.name), ($1.amount, $1.category.name)) }
            rows += onlyBefore.map { entry in
                Row(
                    category: entry.category, amountMinor: 0, count: 0, sharePercent: 0, hasUsd: false,
                    previousMinor: entry.amount, previousCount: before.counts[entry.index] ?? 0,
                    change: changeOf(0, entry.amount, soFar: soFar)
                )
            }
        }

        let buckets = Self.buckets(book, kind: kind, period: period)
        let usdPresent = now.usdPresent || (comparable && before?.usdPresent == true)
        return AnalyticsReport(
            kind: kind,
            frame: frame,
            comparable: comparable,
            totalMinor: now.total,
            hasUsd: rows.contains(where: \.hasUsd),
            previousTotalMinor: comparable ? previousTotal : nil,
            change: comparable ? changeOf(now.total, previousTotal, soFar: soFar) : nil,
            rows: rows,
            insight: insight(rows, kind: kind, comparable: comparable, soFar: soFar, frame: frame, total: now.total),
            usd: Usd(
                present: usdPresent,
                missingRate: usdPresent && book.rate == nil,
                rateMinor: usdPresent ? book.rate?.minor : nil,
                source: usdPresent ? book.rate?.source : nil
            ),
            buckets: buckets,
            scaleMinor: buckets.map(\.amountMinor).max() ?? 0
        )
    }

    private static func sums(_ book: AnalyticsBook, kind: Record.Kind, from: Int, to: Int) -> Sums {
        var sums = Sums()
        for place in book.range(from: from, to: to) {
            let entry = book.entries[place]
            // Dollars of this kind among the numbers shown — present even without a rate (`analyticsUsdOf`)
            if entry.isUsd, !entry.needsReview, entry.counts == kind {
                sums.usdPresent = true
            }
            guard let minor = entry.minor, !entry.needsReview, entry.counts == kind else { continue }
            sums.total += minor
            sums.amounts[entry.category, default: 0] += minor
            sums.counts[entry.category, default: 0] += 1
            if entry.isUsd {
                sums.usd.insert(entry.category)
            }
        }
        return sums
    }

    /// A bar a day for a week and a month, a bar a month for a year — every one of the period, empty ones too.
    static func buckets(_ book: AnalyticsBook, kind: Record.Kind, period: AnalyticsPeriod) -> [Bucket] {
        let starts: [Int] = period.span == .year
            ? (0..<12).map { AnalyticsPeriod.containing(period.from, span: .month).shifted($0).from }
            : Array(period.from...period.to)
        var amounts = [Int](repeating: 0, count: starts.count)
        var counts = [Int](repeating: 0, count: starts.count)
        var slot = 0
        for place in book.range(from: period.from, to: period.to) {
            let entry = book.entries[place]
            guard let minor = entry.minor, !entry.needsReview, entry.counts == kind else { continue }
            // Entries come by day: the slot only moves forward
            while slot + 1 < starts.count, starts[slot + 1] <= entry.day {
                slot += 1
            }
            amounts[slot] += minor
            counts[slot] += 1
        }
        return starts.indices.map { index in
            let to = index + 1 < starts.count ? starts[index + 1] - 1 : period.to
            return Bucket(id: starts[index], to: to, amountMinor: amounts[index], count: counts[index])
        }
    }

    // MARK: - The server's rules

    /// The larger first, then by the name as Russian sorts it.
    static func byAmount(_ left: (Int, String), _ right: (Int, String)) -> Bool {
        if left.0 != right.0 { return left.0 > right.0 }
        return left.1.compare(right.1, locale: Locale(identifier: "ru")) == .orderedAscending
    }

    /// Whole percents of the total that add up to exactly 100: the largest remainders get the points left (`sharesOf`).
    static func sharesOf(_ amounts: [Int]) -> [Int] {
        let total = amounts.reduce(0) { $0 + max(0, $1) }
        guard total > 0 else { return amounts.map { _ in 0 } }
        var parts = amounts.enumerated().map { index, amount in
            let scaled = max(0, amount).multipliedFullWidth(by: 100)
            let (share, remainder) = total.dividingFullWidth((scaled.high, scaled.low))
            return (index: index, amount: amount, share: share, remainder: remainder)
        }
        var left = 100 - parts.reduce(0) { $0 + $1.share }
        let order = parts.filter { $0.amount > 0 }.sorted { a, b in
            if a.remainder != b.remainder { return a.remainder > b.remainder }
            if a.amount != b.amount { return a.amount > b.amount }
            return a.index < b.index
        }
        for part in order where left > 0 {
            parts[part.index].share += 1
            left -= 1
        }
        return parts.map(\.share)
    }

    /// `Math.round` of the server: half up.
    private static func rounded(_ value: Double) -> Int {
        Int((value + 0.5).rounded(.down))
    }

    /// The change against the period before; `soFar` — income of a period not over, which never «falls» (`changeOf`).
    static func changeOf(_ current: Int, _ previous: Int, soFar: Bool) -> Change {
        let diff = current - previous
        if soFar, previous > 0, current < previous {
            if current <= 0 { return Change(kind: .notYet, percent: 0, diffMinor: diff) }
            let percent = min(99, max(1, rounded(Double(current) / Double(previous) * 100)))
            return Change(kind: .soFar, percent: percent, diffMinor: diff)
        }
        guard previous > 0 else { return Change(kind: .new, percent: nil, diffMinor: diff) }
        let percent = rounded(Double(diff) / Double(previous) * 100)
        if percent == 0 { return Change(kind: .same, percent: 0, diffMinor: diff) }
        return percent > 0
            ? Change(kind: .up, percent: percent, diffMinor: diff)
            : Change(kind: .down, percent: -percent, diffMinor: diff)
    }

    /// One insight by the rules of `insightOf`: the first days — wait; then the category that grew most (income — any,
    /// expenses — from 3 operations in both periods), else the one that fell most (not for income still coming), else
    /// the largest.
    private static func insight(
        _ rows: [Row], kind: Record.Kind, comparable: Bool, soFar: Bool, frame: AnalyticsFrame, total: Int
    ) -> Insight? {
        guard total > 0, let largest = rows.first else { return nil }
        if let first = frame.firstDays { return .tooEarly(days: first.days, daysLeft: first.daysLeft) }
        if comparable {
            let enough = rows.filter { row in
                kind == .income || (row.count >= minOperations && (row.previousCount ?? 0) >= minOperations)
            }
            let diff = { (row: Row) in row.amountMinor - (row.previousMinor ?? 0) }
            let order = { (a: Row, b: Row) in byAmount((a.amountMinor, a.category.name), (b.amountMinor, b.category.name)) }
            let ups = enough.filter { diff($0) > 0 }.sorted { diff($0) != diff($1) ? diff($0) > diff($1) : order($0, $1) }
            let downs = soFar ? [] : enough.filter { diff($0) < 0 }.sorted { diff($0) != diff($1) ? diff($0) < diff($1) : order($0, $1) }
            if let pick = ups.first ?? downs.first {
                guard let previous = pick.previousMinor, previous != 0 else {
                    return .new(name: pick.category.name, amountMinor: pick.amountMinor)
                }
                return .change(name: pick.category.name, up: diff(pick) > 0, diffMinor: abs(diff(pick)))
            }
        }
        return .largest(name: largest.category.name, sharePercent: largest.sharePercent)
    }
}
