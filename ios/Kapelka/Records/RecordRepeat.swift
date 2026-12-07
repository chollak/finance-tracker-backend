import Foundation

/// «Повторить» of a record (#663): the same record today, as a ready record through the queue of the quick chips
/// (#655) — on screen at once, sent with a connection to `POST /api/quick-capture/record` without a parse, with
/// «Отменить» on the bar, one record however often the queue sends it (one `clientId`).
enum RecordRepeat {
    /// What the server takes of a note or a merchant (`READY_RECORD_LIMITS`), in UTF-16 units: a longer one would refuse
    /// the record.
    static let textLimit = 200

    /// The record as a ready record of today: type, amount, currency, category, account, note and merchant. `nil` —
    /// «Повторить» is not offered: deleted or archived, without a category the copy has for its type, a zero amount,
    /// or a meaning other than a plain expense or income — a transfer or a debt would come back as an ordinary
    /// expense. An account the copy does not have any more is left out: the server takes the currency's default.
    static func ready(_ record: CopyRecord, categories: [CopyCategory], accounts: [CopyAccount]) -> ReadyRecord? {
        guard !record.isDeleted, !record.isArchived, record.amountMinor > 0, isPlain(record),
              let categoryId = record.categoryId,
              let category = categories.first(where: { $0.id == categoryId && $0.type == record.type }) else {
            return nil
        }
        let account = record.accountId.flatMap { id in accounts.contains { $0.id == id } ? id : nil }
        let merchant = text(record.merchant ?? "")
        return ReadyRecord(
            amountMinor: record.amountMinor, currency: record.currency, type: record.type, categoryId: categoryId,
            note: text(record.description), accountId: account, categoryName: category.name,
            merchant: merchant.isEmpty ? nil : merchant
        )
    }

    /// A plain expense or income: the server's other meanings stay theirs (`FrequentRecords.semanticTypes`); one it
    /// does not know counts as the record's type, as the server reads it.
    private static func isPlain(_ record: CopyRecord) -> Bool {
        record.semanticType == record.type.rawValue || !FrequentRecords.semanticTypes.contains(record.semanticType)
    }

    /// Cut to `textLimit` as the server counts — UTF-16 units, JavaScript's `length` (#679): an emoji is two of them.
    /// Whole characters only, so a flag or an emoji is never split in half.
    private static func text(_ value: String) -> String {
        let tidy = FrequentRecords.tidy(value)
        guard tidy.utf16.count > textLimit else { return tidy }
        var units = 0
        var kept = ""
        for character in tidy {
            units += character.utf16.count
            guard units <= textLimit else { break }
            kept.append(character)
        }
        return kept
    }
}

/// A part of a record split by «Разделить» (#720): its category and amount, in the record's currency.
struct SplitPart: Equatable, Sendable {
    let categoryId: String
    let amountMinor: Int
}
