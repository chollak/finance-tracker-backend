import Foundation

/// A frequent expense, as a chip writes it again in one tap: `FrequentRecord` of the server (#655).
struct FrequentRecord: Codable, Equatable, Sendable {
    let categoryId: String
    /// The note as it was written the last time; may be empty.
    let note: String
    let amountMinor: Int
    let currency: String
    /// The account of the latest of these records.
    let accountId: String?
    /// How many times it was written in the period.
    let count: Int
}

/// The server's rule of the quick chips (`FREQUENT_RECORDS_RULE`, `src/modules/transaction/domain/frequentRecords.ts`),
/// counted from the copy on the phone (#655): up to 6 of the most frequent «category + note + amount» of the last 30
/// days, each at least 3 times. `tests/fixtures/frequentRecords.json` holds both sides to the same answer.
enum FrequentRecords {
    static let days = 30
    static let minRepeats = 3
    static let limit = 6

    /// The server's semantic types: anything else on an expense counts as `expense` (`normalizeSemanticType`).
    static let semanticTypes: Set<String> = [
        "expense", "income", "own_transfer", "saving_deposit", "debt", "reimbursement", "cash_withdrawal", "group_payment",
    ]

    /// The first day of the period that ends on `today` (`YYYY-MM-DD`).
    static func firstDay(endingOn today: String) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        guard let end = formatter.date(from: today),
              let start = calendar.date(byAdding: .day, value: -(days - 1), to: end) else { return today }
        return formatter.string(from: start)
    }

    /// The frequent expenses among `records` of the period from `firstDay(endingOn: today)` to `today`.
    static func pick(_ records: [CopyRecord], today: String) -> [FrequentRecord] {
        let from = firstDay(endingOn: today)
        struct Group {
            var count: Int
            var latest: CopyRecord
            let order: Int
        }
        var groups: [String: Group] = [:]
        // The server reads them newest day first (`ORDER BY date DESC`); groups that tie keep that order
        let inPeriod = records
            .filter { record in
                let day = String(record.date.prefix(10))
                return !record.isDeleted && !record.isArchived && day >= from && day <= today
            }
            .sorted { String($0.date.prefix(10)) > String($1.date.prefix(10)) }
        for record in inPeriod {
            guard isRealExpense(record), let category = record.categoryId else { continue }
            let key = [category, noteKey(record.description), String(record.amountMinor), record.currency].joined(separator: "\u{0}")
            if var group = groups[key] {
                group.count += 1
                if isNewer(record, than: group.latest) { group.latest = record }
                groups[key] = group
            } else {
                groups[key] = Group(count: 1, latest: record, order: groups.count)
            }
        }
        return groups.values
            .filter { $0.count >= minRepeats }
            .sorted { first, second in
                if first.count != second.count { return first.count > second.count }
                if isNewer(first.latest, than: second.latest) { return true }
                if isNewer(second.latest, than: first.latest) { return false }
                return first.order < second.order
            }
            .prefix(limit)
            .map { group in
                FrequentRecord(
                    categoryId: group.latest.categoryId ?? "",
                    note: tidy(group.latest.description),
                    amountMinor: group.latest.amountMinor,
                    currency: group.latest.currency,
                    accountId: group.latest.accountId,
                    count: group.count
                )
            }
    }

    /// Written from a bank's file (#635): its note is the bank's line, not what the user writes — never a chip.
    private static let fromTheBank: Set<String> = ["statement", "receipt"]

    /// Real everyday spending: not income, not own money moving, not a record still awaiting review, not the bank's.
    private static func isRealExpense(_ record: CopyRecord) -> Bool {
        guard record.type == .expense, !record.needsReview else { return false }
        if let source = record.source, fromTheBank.contains(source) { return false }
        return record.semanticType == "expense" || !semanticTypes.contains(record.semanticType)
    }

    /// «Кофе», «кофе », «КОФЕ» are one note; «ёлка» and «елка» too.
    static func noteKey(_ note: String) -> String {
        tidy(note).lowercased(with: Locale(identifier: "ru_RU")).replacingOccurrences(of: "ё", with: "е")
    }

    /// Spaces around off, runs of them made one.
    static func tidy(_ text: String) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// Newest first: by date, then by when it was written.
    private static func isNewer(_ first: CopyRecord, than second: CopyRecord) -> Bool {
        if first.date != second.date { return first.date > second.date }
        return (first.createdAt ?? "") > (second.createdAt ?? "")
    }
}

/// A quick chip over the field (board «Главная», FT-114): «Кофе 25 000» with its category's colour; a tap writes it.
struct QuickChip: Identifiable, Equatable, Sendable {
    let id: String
    /// The note; the category's name when it was written without one.
    let name: String
    /// «25 000», «9,99» — without sign and unit, as the board draws it.
    let amount: String
    /// The category's Pastel colour, `mint`…
    let color: String
    /// «Записать сразу: Кофе, 25 000 сум».
    let accessibilityLabel: String
    let record: ReadyRecord
}

/// A chip of the prototype for a newcomer without frequent expenses (`STARTER_CHIPS` of `quickChips.ts`).
struct StarterChip: Sendable {
    let note: String
    let amountMinor: Int
    /// The starter category it goes to, whatever the user renamed it to.
    let presetKey: String
}

/// The chips the copy offers (`quickChips` of `webapp/src/features/quick-capture/model/quickChips.ts`): the frequent
/// expenses in a visible category with an account of their currency, else the four starters.
enum QuickChips {
    static let starters: [StarterChip] = [
        StarterChip(note: "Кофе", amountMinor: 2_500_000, presetKey: "cafe"),
        StarterChip(note: "Такси", amountMinor: 1_800_000, presetKey: "transport"),
        StarterChip(note: "Обед", amountMinor: 4_500_000, presetKey: "cafe"),
        StarterChip(note: "Продукты", amountMinor: 15_000_000, presetKey: "groceries"),
    ]

    static func make(
        frequent: [FrequentRecord],
        categories: [CopyCategory],
        accounts: [CopyAccount],
        defaultAccountId: String?
    ) -> [QuickChip] {
        let offered = categories.filter { $0.type == .expense && !$0.isHidden }
        let fromFrequent = frequent.enumerated().compactMap { index, item -> QuickChip? in
            guard let category = offered.first(where: { $0.id == item.categoryId }) else { return nil }
            guard case let .some(account) = account(item.accountId, item.currency, accounts, defaultAccountId) else {
                return nil
            }
            return chip("f\(index)", item.note, item.amountMinor, item.currency, category, account)
        }
        if !fromFrequent.isEmpty { return fromFrequent }
        return starters.enumerated().compactMap { index, starter -> QuickChip? in
            guard let category = offered.first(where: { $0.presetKey == starter.presetKey }),
                  case let .some(account) = account(nil, "UZS", accounts, defaultAccountId) else { return nil }
            return chip("s\(index)", starter.note, starter.amountMinor, "UZS", category, account)
        }
    }

    /// The account a chip writes to: its own while visible, else the default one if it has the chip's currency, else
    /// the first visible one of that currency. `.some(nil)` — no accounts at all: the server takes the default;
    /// `nil` — accounts, but none of that currency: no chip.
    private static func account(
        _ wanted: String?, _ currency: String, _ accounts: [CopyAccount], _ defaultAccountId: String?
    ) -> CopyAccount?? {
        guard !accounts.isEmpty else { return .some(nil) }
        let ofCurrency = accounts.filter { !$0.isHidden && $0.currency == currency }
        let found = ofCurrency.first { $0.id == wanted }
            ?? ofCurrency.first { $0.id == defaultAccountId }
            ?? ofCurrency.first
        guard let found else { return .none }
        return .some(found)
    }

    private static func chip(
        _ id: String, _ note: String, _ amountMinor: Int, _ currency: String, _ category: CopyCategory, _ account: CopyAccount?
    ) -> QuickChip {
        let name = note.isEmpty ? category.name : note
        return QuickChip(
            id: id,
            name: name,
            amount: MoneyText.bare(minor: amountMinor, currency: currency),
            color: category.color,
            accessibilityLabel: "Записать сразу: \(name), \(MoneyText.format(minor: amountMinor, currency: currency))",
            record: ReadyRecord(
                amountMinor: amountMinor, currency: currency, type: .expense, categoryId: category.id, note: note,
                accountId: account?.id, categoryName: category.name
            )
        )
    }

    /// `defaultAccountId` of the copy's settings.
    static func defaultAccountId(_ settings: JSONValue?) -> String? {
        guard case let .object(fields)? = settings, case let .string(id)? = fields["defaultAccountId"] else { return nil }
        return id
    }
}
