import Foundation

/// The history of «Записи» worked out once per read of the copy (#658, `ios/UX.md` «Без лагов»), off the main thread:
/// each record's day, row and search key, and the whole history by day. A search or a filter only picks from it — no
/// formatting, no lower-casing per keystroke.
struct RecordsIndex: Sendable {
    /// A record with all the list needs of it.
    struct Entry: Sendable {
        let item: DayItem
        /// The keys of the note, the category and the account (`RecordsSearch.searchText`).
        let searchText: String
        /// Whole сум or dollars, for the digits of a search.
        let wholeAmount: String

        var record: Record { item.record }
    }

    let entries: [Entry]
    /// The list without a search or a filter.
    let allDays: [RecordDay]
    /// The day the titles were counted from: «Сегодня» moves at midnight.
    let today: String
    let usdRateMinor: Int?
    /// The months with records, `YYYY-MM`, newest first: the month filter's menu (#817).
    let months: [String]
    private let positions: [String: Int]

    static let empty = RecordsIndex(entries: [], allDays: [], today: "", usdRateMinor: nil, months: [], positions: [:])

    /// Everything the list shows of this read.
    static func build(_ history: CopyHistory, now: Date, calendar: Calendar) -> RecordsIndex {
        let names = Dictionary(history.accounts.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        let entries = history.records.map { record in
            Entry(
                item: RecordDays.item(for: record, accountNames: names, calendar: calendar),
                searchText: RecordsSearch.searchText(of: record, accountName: record.accountId.flatMap { names[$0] }),
                wholeAmount: RecordsSearch.wholeAmount(of: record)
            )
        }
        return RecordsIndex(
            entries: entries,
            allDays: RecordDays.grouped(
                entries.map(\.item), now: now, calendar: calendar, lastDayComplete: true,
                usdRateMinor: history.usdRateMinor
            ),
            today: day(of: now, calendar: calendar),
            usdRateMinor: history.usdRateMinor,
            months: Set(history.records.map { String($0.date.prefix(7)) }).sorted(by: >),
            positions: Dictionary(
                entries.indices.map { (entries[$0].record.id, $0) }, uniquingKeysWith: { first, _ in first }
            )
        )
    }

    func record(id: String) -> Record? {
        positions[id].map { entries[$0].record }
    }

    /// What a search and the filters leave of the history, by day, with the line «2 записи · −109 000 сум».
    func found(_ filter: RecordsFilter, now: Date, calendar: Calendar) -> RecordsFound? {
        guard !filter.isEmpty else {
            return RecordsFound(filter: filter, days: allDays, summary: nil)
        }
        var checked = 0
        var cancelled = false
        let shown = entries.filter { entry in
            // A newer search replaced this one: stop between records
            checked += 1
            if checked % 1024 == 0, Task.isCancelled { cancelled = true }
            return !cancelled
                && (filter.accountId == nil || entry.record.accountId == filter.accountId)
                && (filter.categoryId == nil || entry.record.categoryId == filter.categoryId)
                && (filter.month.map { entry.record.date.hasPrefix($0) } ?? true)
                && (filter.kind == nil || entry.record.type == filter.kind)
                && (filter.search?.matches(searchText: entry.searchText, wholeAmount: entry.wholeAmount) ?? true)
        }
        guard !cancelled else { return nil }
        return RecordsFound(
            filter: filter,
            days: RecordDays.grouped(
                shown.map(\.item), now: now, calendar: calendar, lastDayComplete: true, usdRateMinor: usdRateMinor
            ),
            summary: shown.isEmpty ? nil : RecordsFilters.summary(shown.map(\.record))
        )
    }

    /// `YYYY-MM-DD` of a moment on the calendar.
    static func day(of moment: Date, calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: moment)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}

/// A query as it narrows the list: the search parsed. Two queries that differ only in spaces or signs search the same.
struct RecordsFilter: Equatable, Sendable {
    let search: RecordsSearch?
    let accountId: String?
    let categoryId: String?
    let month: String?
    let kind: Record.Kind?

    init(_ query: RecordsQuery) {
        search = RecordsSearch(query.text)
        accountId = query.accountId
        categoryId = query.categoryId
        month = query.month
        kind = query.kind
    }

    var isEmpty: Bool { search == nil && accountId == nil && categoryId == nil && month == nil && kind == nil }
}

/// The list for one filter, ready for the screen.
struct RecordsFound: Sendable {
    let filter: RecordsFilter
    let days: [RecordDay]
    let summary: String?
}

extension CopyHistory {
    /// The same rows in the list: the records, the accounts that name them and the rate of the days' totals. Notes,
    /// categories and the copy's meta are cheap and are taken from each read without building the list again.
    func listsTheSame(as other: CopyHistory) -> Bool {
        usdRateMinor == other.usdRateMinor && accounts == other.accounts && records == other.records
    }
}
