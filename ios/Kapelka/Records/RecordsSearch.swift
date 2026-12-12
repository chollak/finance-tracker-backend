import Foundation

/// The search and the filters of «Записи» (#483) over the copy on the phone, by the rules of the Mini App's history
/// (FT-107, FT-116: `parseHistorySearch`, `historyQuery` of `SqliteTransactionRepository`): every word must be found —
/// in the note or the merchant, the category's name or the account's name — and the digits, all of them together, must
/// start the amount in whole сум or dollars. The account and the category narrow it further. No network needed.
struct RecordsQuery: Equatable, Sendable {
    var text = ""
    var accountId: String?
    var categoryId: String?
    /// A calendar month, `YYYY-MM` (#817).
    var month: String?
    /// Only spending or only income (#959): the chips «Расходы» and «Доходы».
    var kind: Record.Kind?

    /// No search and no filter: the whole history.
    var isEmpty: Bool {
        RecordsSearch(text) == nil && accountId == nil && categoryId == nil && month == nil && kind == nil
    }

    /// «Расходы» or «Доходы» on, or off when it was on. A chosen category of the other kind is let go: together they
    /// would show nothing.
    mutating func toggle(_ kind: Record.Kind, categoryKind: (String) -> Record.Kind?) {
        if self.kind == kind {
            self.kind = nil
            return
        }
        self.kind = kind
        if let categoryId, let other = categoryKind(categoryId), other != kind {
            self.categoryId = nil
        }
    }
}

/// A search as the server reads it (`parseHistorySearch`): «Такси наличные» → two words; «25 000» → the amount
/// 25000…; «кофе −25,5» → «кофе» and 255…. Signs, spaces, points and commas separate words and are not searched.
struct RecordsSearch: Equatable, Sendable {
    let words: [String]
    let amountDigits: String

    /// `nil` for a query with nothing to search.
    init?(_ query: String) {
        let key = Self.key(query).replacingOccurrences(of: #"[−+-]"#, with: " ", options: .regularExpression)
        let digits = key.filter(\.isASCIIDigit)
        let words = key
            .replacingOccurrences(of: #"[0-9\s.,]+"#, with: " ", options: .regularExpression)
            .split(separator: " ")
            .map(String.init)
        guard !words.isEmpty || !digits.isEmpty else { return nil }
        self.words = words
        amountDigits = String(digits)
    }

    /// Text as it is searched (`searchKey`): lower case by Russian rules, «ё» as «е», single spaces. One pass, no
    /// regular expressions (#658): it runs for every record each time the copy is read.
    static func key(_ text: String) -> String {
        var key = ""
        var space = false
        for character in text.lowercased(with: russian) {
            if character.isWhitespace {
                space = !key.isEmpty
                continue
            }
            if space {
                key.append(" ")
                space = false
            }
            key.append(character == "ё" ? "е" : character)
        }
        return key
    }

    private static let russian = Locale(identifier: "ru_RU")

    /// What a record is searched by, worked out once when the copy is read (#658): the keys of the note with the
    /// merchant, of the category's name and of the account's name, one per line — a word never holds a line break, so
    /// it is found in one of them, as the server looks in each.
    static func searchText(of record: Record, accountName: String?) -> String {
        let note = key([record.description, record.merchant ?? ""].filter { !$0.isEmpty }.joined(separator: " "))
        return [note, key(record.category), accountName.map(key) ?? ""].joined(separator: "\n")
    }

    /// The whole сум or dollars the digits must start: minor units are hundredths, and integer division drops them.
    static func wholeAmount(of record: Record) -> String {
        String(record.amountMinor / 100)
    }

    /// `true` when every word is in the note or merchant, the category's name or the account's name, and the digits
    /// start the amount in whole units.
    func matches(_ record: Record, accountName: String?) -> Bool {
        matches(searchText: Self.searchText(of: record, accountName: accountName), wholeAmount: Self.wholeAmount(of: record))
    }

    /// The same over what was worked out when the copy was read.
    func matches(searchText: String, wholeAmount: String) -> Bool {
        (amountDigits.isEmpty || wholeAmount.hasPrefix(amountDigits)) && words.allSatisfy { searchText.contains($0) }
    }
}

private extension Character {
    var isASCIIDigit: Bool { isASCII && isNumber }
}

/// A chip of an account over the list: the visible accounts in their order; a hidden one only while it is chosen, so
/// it can be let go (the Mini App's `accountFilterChips`).
struct AccountChip: Equatable, Identifiable, Sendable {
    let id: String
    let name: String
}

/// A month of the month filter (#817): `YYYY-MM` and «Декабрь 2026».
struct MonthChip: Equatable, Identifiable, Sendable {
    let id: String
    let name: String
}

/// The category filter's menu: «Расходы», then «Доходы» — the visible categories of each kind in their order,
/// «Другое» last; a kind without categories is left out (the Mini App's `categoryFilterGroups`).
struct CategoryFilterGroup: Equatable, Identifiable, Sendable {
    let title: String
    /// Its categories' kind: with «Расходы» or «Доходы» on, only that group is offered (#959).
    let kind: Record.Kind
    let categories: [RecordCategory]

    var id: String { title }
}

enum RecordsFilters {
    static func accountChips(_ accounts: [CopyAccount], chosen: String?) -> [AccountChip] {
        let sorted = accounts.sorted { ($0.sortOrder, $0.id) < ($1.sortOrder, $1.id) }
        return sorted
            .filter { !$0.isHidden || $0.id == chosen }
            .map { AccountChip(id: $0.id, name: $0.name) }
    }

    /// The months with records, newest first, as the filter's menu names them.
    static func monthChips(_ months: [String]) -> [MonthChip] {
        months.compactMap { month in monthTitle(month).map { MonthChip(id: month, name: $0) } }
    }

    /// «Декабрь 2026» of `2026-12`; `nil` for anything else.
    static func monthTitle(_ month: String) -> String? {
        let parts = month.split(separator: "-")
        guard parts.count == 2, let number = Int(parts[1]), (1...12).contains(number) else { return nil }
        return "\(HomeWords.monthNominative[number - 1].capitalized) \(parts[0])"
    }

    static func categoryGroups(_ categories: [CopyCategory]) -> [CategoryFilterGroup] {
        [(Record.Kind.expense, "Расходы"), (Record.Kind.income, "Доходы")].compactMap { kind, title in
            let ofKind = categories
                .filter { $0.type == kind && !$0.isHidden }
                .sorted { ($0.isOther ? 1 : 0, $0.sortOrder, $0.id) < ($1.isOther ? 1 : 0, $1.sortOrder, $1.id) }
                .map(RecordCategory.init(copy:))
            return ofKind.isEmpty ? nil : CategoryFilterGroup(title: title, kind: kind, categories: ofKind)
        }
    }

    /// The line under the chips (FilterChips.md): how many records were found and their net — «2 записи · −109 000
    /// сум»; each currency apart, as the day's total (decision 2026-10-31).
    static func summary(_ records: [Record]) -> String {
        ([WrittenText.records(records.count)] + RecordDays.totals(of: records).map(\.text)).joined(separator: " · ")
    }

    /// What an empty result says (board «История · ничего не найдено»): what was searched, then the way out.
    static func nothingFound(text: String, category: String?, account: String?, month: String? = nil) -> String {
        var parts: [String] = []
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { parts.append("по запросу «\(trimmed)»") }
        if let month { parts.append("за \(month.lowercased())") }
        if let category { parts.append("в категории «\(category)»") }
        if let account { parts.append("на счёте «\(account)»") }
        return "Ничего нет \(parts.joined(separator: ", ")). Попробуйте другое слово или снимите фильтр."
    }

    static let nothingFoundTitle = "Ничего не нашлось"
    static let resetAll = "Сбросить поиск и фильтры"
}
