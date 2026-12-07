import Foundation

/// «Итоги ноября» (roadmap №5, 2026-12): the first week of a month Home sums up the month before — what was spent,
/// against the month before it, and the three largest categories. On the 1st at 10:00 a notification points to it.
struct MonthRecap: Equatable, Sendable {
    /// «Итоги ноября».
    let title: String
    /// «Потрачено 8 400 000 сум · на 12% меньше, чем в октябре».
    let spent: String
    /// «Продукты — 2 100 000 сум», the largest first.
    let top: [String]

    /// Days of a month the recap of the one before stays on Home.
    static let days = 7

    /// `month` — the month summed up; `before` — the one before it, to compare with.
    static func make(_ book: MoneyBook, month: MonthRange, before: MonthRange, categories: [CopyCategory]) -> MonthRecap? {
        let totals = book.month(month)
        guard totals.expenseMinor > 0 else { return nil }
        let earlier = book.month(before).expenseMinor
        let index = month.month - 1
        var spent = "Потрачено \(MoneyText.format(minor: totals.expenseMinor, currency: "UZS"))"
        if earlier > 0 {
            let change = Int((Double(totals.expenseMinor - earlier) * 100 / Double(earlier)).rounded())
            let previous = HomeWords.monthPrepositional[before.month - 1]
            spent += change == 0 ? " · как в \(previous)" : " · на \(abs(change))% \(change > 0 ? "больше" : "меньше"), чем в \(previous)"
        }
        return MonthRecap(
            title: "Итоги \(HomeWords.monthGenitive[index])", spent: spent,
            top: top(book, month: month, categories: categories)
        )
    }

    /// The three categories of the most expenses; a subcategory counts in its parent, as «Аналитика» counts it.
    private static func top(_ book: MoneyBook, month: MonthRange, categories: [CopyCategory]) -> [String] {
        let byId = Dictionary(categories.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var sums: [String: Int] = [:]
        for record in book.records where !record.isArchived && !record.isDeleted && !record.needsReview
            && month.contains(record.date) && MoneyBook.countsAs(record) == .expense {
            guard let minor = MoneyBook.uzsMinor(of: record, usdRateMinor: book.usdRateMinor) else { continue }
            let category = record.categoryId.flatMap { byId[$0] }
            let shown = category?.parentId.flatMap { byId[$0] } ?? category
            sums[shown?.name ?? "Без категории", default: 0] += minor
        }
        return sums.sorted { ($0.value, $1.key) > ($1.value, $0.key) }
            .prefix(3)
            .map { "\($0.key) — \(MoneyText.format(minor: $0.value, currency: "UZS"))" }
    }
}
