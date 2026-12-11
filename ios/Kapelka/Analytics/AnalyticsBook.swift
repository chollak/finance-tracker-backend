import Foundation

/// The copy made ready for analytics once per change of it (#656, `ios/UX.md` «Без лагов»): each record that counts —
/// not deleted, not archived — with its day as a number, its amount in сум at the rate in effect and what it counts
/// as, sorted by day. Any period is then a binary search and one pass over its own records, so stepping through weeks,
/// months and years over 30 000 records reads nothing again.
struct AnalyticsBook: Sendable {
    struct Entry: Sendable {
        let day: Int
        /// In сум minor units; `nil` — dollars without a rate: left out, as on the server.
        let minor: Int?
        /// Income or a real expense; `nil` — a movement of own money (`MoneyBook.countsAs`).
        let counts: Record.Kind?
        let needsReview: Bool
        let isUsd: Bool
        /// The place of the category in `categories`.
        let category: Int
        /// The place of the record in `records`.
        let record: Int
    }

    /// A category as analytics names it: the copy's, or «Другое» for a record without one the copy knows
    /// (`transactionFromEntity`: `categoryRef?.name ?? 'Другое'`).
    struct Category: Hashable, Sendable {
        /// `categoryId`, or the name for a record without one (`keyOf` of the server).
        let key: String
        let name: String
        let color: String
    }

    /// The rate dollars are converted at, and whose it is.
    struct Rate: Equatable, Sendable {
        let minor: Int
        /// `cbu` or `own`.
        let source: String?
    }

    let entries: [Entry]
    let records: [CopyRecord]
    let categories: [Category]
    /// The day of the first record not deleted and not archived (`findFirstRecordDate`).
    let firstDay: Int?
    let rate: Rate?
    /// Account names by id: the caption of a category's operations.
    let accountNames: [String: String]
    /// Category colours and names by id, for the record rows.
    let copyCategories: [String: CopyCategory]

    /// A record's amount as it counts: a refund takes off (#934).
    func countedMinor(_ record: CopyRecord) -> Int? {
        MoneyBook.countedMinor(of: record, usdRateMinor: rate?.minor)
    }

    static let empty = AnalyticsBook(
        entries: [], records: [], categories: [], firstDay: nil, rate: nil, accountNames: [:], copyCategories: [:]
    )

    static func make(
        records: [CopyRecord], categories: [CopyCategory], accounts: [CopyAccount], usdRate: JSONValue?
    ) -> AnalyticsBook {
        let rate = Self.rate(usdRate)
        let byId = Dictionary(categories.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var keys: [String: Int] = [:]
        var named: [Category] = []
        var kept: [CopyRecord] = []
        var entries: [Entry] = []
        kept.reserveCapacity(records.count)
        entries.reserveCapacity(records.count)
        var firstDay: Int?
        for record in records where !record.isDeleted && !record.isArchived {
            guard let day = DayNumber.of(record.date) else { continue }
            firstDay = min(firstDay ?? day, day)
            // A subcategory counts in its parent (#711): «Семья» holds «Жена»; the parent's page lists both
            let own = record.categoryId.flatMap { byId[$0] }
            let category = own?.parentId.flatMap { byId[$0] } ?? own
            let key = category?.id ?? record.categoryId ?? "Другое"
            let index: Int
            if let known = keys[key] {
                index = known
            } else {
                index = named.count
                keys[key] = index
                named.append(Category(key: key, name: category?.name ?? "Другое", color: category?.color ?? "mist"))
            }
            entries.append(Entry(
                day: day,
                minor: MoneyBook.countedMinor(of: record, usdRateMinor: rate?.minor),
                counts: MoneyBook.countsAs(record, refunds: true),
                needsReview: record.needsReview,
                isUsd: record.currency == "USD",
                category: index,
                record: kept.count
            ))
            kept.append(record)
        }
        // Stable: the copy's order (newest written first) stays within a day
        let sorted = entries.enumerated().sorted { ($0.element.day, $0.offset) < ($1.element.day, $1.offset) }.map(\.element)
        return AnalyticsBook(
            entries: sorted,
            records: kept,
            categories: named,
            firstDay: firstDay,
            rate: rate,
            accountNames: Dictionary(accounts.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first }),
            copyCategories: byId
        )
    }

    /// The places in `entries` of the records from `from` to `to`, both days included.
    func range(from: Int, to: Int) -> Range<Int> {
        lowerBound(from)..<lowerBound(to + 1)
    }

    private func lowerBound(_ day: Int) -> Int {
        var low = 0
        var high = entries.count
        while low < high {
            let middle = (low + high) / 2
            if entries[middle].day < day {
                low = middle + 1
            } else {
                high = middle
            }
        }
        return low
    }

    /// `usdRate.effective` of the copy: the user's own rate, else the Central Bank's.
    private static func rate(_ value: JSONValue?) -> Rate? {
        guard let minor = UsdRate.effectiveMinor(value) else { return nil }
        guard case let .object(rate)? = value, case let .object(effective)? = rate["effective"],
              case let .string(source)? = effective["source"] else { return Rate(minor: minor, source: nil) }
        return Rate(minor: minor, source: source)
    }
}
