import Foundation

/// One category of a period (#656, `GET /api/analytics/categories/:id`, board «Аналитика · категория «Кафе»»): its
/// total and change, compared as the period is, its bars and its operations by day, newest first — ready to draw.
struct AnalyticsCategoryPage: Equatable, Sendable {
    struct Line: Equatable, Sendable, Identifiable {
        let id: String
        let line: RecordLine
    }

    struct Day: Equatable, Sendable, Identifiable {
        let id: Int
        /// «Вчера, 13 октября».
        let title: String
        /// «−145 000 сум».
        let total: String
        let lines: [Line]
    }

    let key: String
    let name: String
    let letter: String
    let color: String
    /// «1–14 октября».
    let label: String
    /// «1 092 000».
    let amount: String
    /// «14% расходов · 10 операций · в среднем 109 200 сум».
    let details: String
    /// «↑ 40% к 1–14 сентября · на 312 000 сум больше».
    let compare: String?
    let chart: AnalyticsChartData
    let days: [Day]
}

extension AnalyticsCategoryPage {
    /// The category's records of the period: of its kind, counted (`countsAs`), dollars without a rate too — newest
    /// first by day, then by the moment written, then by id (`newestFirst`).
    static func records(_ book: AnalyticsBook, key: String, kind: Record.Kind, period: AnalyticsPeriod) -> [CopyRecord] {
        book.range(from: period.from, to: period.to)
            .map { book.entries[$0] }
            .filter { $0.counts == kind && !$0.needsReview && book.categories[$0.category].key == key }
            .sorted { a, b in
                if a.day != b.day { return a.day > b.day }
                let left = book.records[a.record]
                let right = book.records[b.record]
                if (left.createdAt ?? "") != (right.createdAt ?? "") { return (left.createdAt ?? "") > (right.createdAt ?? "") }
                return left.id > right.id
            }
            .map { book.records[$0.record] }
    }

    static func make(_ book: AnalyticsBook, report: AnalyticsReport, key: String) -> AnalyticsCategoryPage? {
        guard let row = report.rows.first(where: { $0.id == key }) else { return nil }
        let frame = report.frame
        let words = AnalyticsWords(frame)
        let kind = report.kind
        let own = records(book, key: key, kind: kind, period: frame.period)

        var details = ["\(row.sharePercent)% \(AnalyticsWords.genitive(kind))"]
        details.append("\(row.count) \(AnalyticsWords.plural(row.count, "операция", "операции", "операций"))")
        if row.count > 1 {
            details.append("в среднем \(AnalyticsWords.som(row.amountMinor / row.count))")
        }

        var compare: String?
        if report.comparable, let change = row.change, let previous = words.previous, let before = row.previousMinor {
            compare = switch change.kind {
            case .up, .down:
                "\(AnalyticsPage.changeMeta(change)) \(previous.to) · \(AnalyticsWords.diff(change.diffMinor))"
            case .same: "Столько же, \(previous.like)"
            case .new: "\(previous.inside.prefix(1).uppercased() + previous.inside.dropFirst()) не было"
            case .soFar, .notYet: "За \(previous.whole) — \(AnalyticsWords.som(before))"
            }
        }

        let buckets = categoryBuckets(own, period: frame.period, book: book)
        let scale = buckets.map(\.amountMinor).max() ?? 0
        let byDay = Dictionary(grouping: own) { DayNumber.of($0.date) ?? 0 }
        let days = byDay.keys.sorted(by: >).map { day in
            let records = byDay[day] ?? []
            let total = records.reduce(0) { $0 + (book.countedMinor($1) ?? 0) }
            // A day of refunds only gives back (#934)
            let sign = kind == .income || total < 0 ? "+" : MoneyText.minus
            return Day(
                id: day,
                title: AnalyticsWords.dayTitle(day, today: frame.today),
                total: "\(sign)\(AnalyticsWords.som(total))",
                lines: records.map { record in
                    let category = record.categoryId.flatMap { book.copyCategories[$0] }
                    return Line(
                        id: record.id,
                        line: RecordLine(
                            record: Record(copy: record, category: category),
                            accountName: record.accountId.flatMap { book.accountNames[$0] }
                        )
                    )
                }
            )
        }

        return AnalyticsCategoryPage(
            key: key,
            name: row.category.name,
            letter: String(row.category.name.prefix(1)).uppercased(),
            color: row.category.color,
            label: words.label,
            amount: AnalyticsWords.approx(row.hasUsd, AnalyticsWords.signed(row.amountMinor)),
            details: details.joined(separator: " · "),
            compare: compare,
            chart: AnalyticsPage.chart(buckets, scaleMinor: scale, frame: frame, total: row.amountMinor),
            days: days
        )
    }

    /// The bars of the category's own records (`daysOf`): dollars without a rate stay out, as they stay out of the sums.
    private static func categoryBuckets(_ records: [CopyRecord], period: AnalyticsPeriod, book: AnalyticsBook) -> [AnalyticsReport.Bucket] {
        let starts: [Int] = period.span == .year
            ? (0..<12).map { AnalyticsPeriod.containing(period.from, span: .month).shifted($0).from }
            : Array(period.from...period.to)
        var amounts = [Int](repeating: 0, count: starts.count)
        var counts = [Int](repeating: 0, count: starts.count)
        for record in records {
            guard let day = DayNumber.of(record.date), let minor = book.countedMinor(record),
                  let slot = starts.lastIndex(where: { $0 <= day }) else { continue }
            amounts[slot] += minor
            counts[slot] += 1
        }
        return starts.indices.map { index in
            AnalyticsReport.Bucket(
                id: starts[index], to: index + 1 < starts.count ? starts[index + 1] - 1 : period.to,
                amountMinor: amounts[index], count: counts[index]
            )
        }
    }
}
