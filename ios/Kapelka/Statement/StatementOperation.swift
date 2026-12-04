import Foundation

/// One operation of a bank statement as `POST /api/statements/parse` gives it (#624,
/// `docs/knowledge-base/07-data-flow/statement-import.md`, «Операция»). The phone reads only what the screens show; the
/// object goes back to `/review` exactly as it came (`raw`): a field or a value this build does not know — a new `kind`,
/// a new source — reaches the server that made it unchanged, and nothing here fails on it.
struct StatementOperation: Codable, Equatable, Sendable, Identifiable {
    /// The object as the server sent it: what `encode` writes back.
    let raw: [String: JSONValue]
    /// `tbc:<id>` or `payme:<hex>:<n>`: the same row of a file loaded again keeps it.
    let externalId: String
    /// `tbc`, `payme` — or a source of a newer server, shown as it is.
    let source: String
    /// The last four digits of the card; `nil` when the file names none.
    let cardLast4: String?
    /// The moment in Tashkent with its offset, `2026-11-08T08:02:00+05:00`: the first ten characters are the day.
    let occurredAt: String
    /// Always above zero, in minor units of `currency`; the sign is `isCredit`.
    let amountMinor: Int
    let currency: String
    /// `credit` — money into the card; anything else reads as a debit.
    let isCredit: Bool
    /// `purchase`, `own_transfer`… — kept as a string: a kind this build does not know is shown as «Операция».
    let kind: String
    /// The shop or the other side; empty when the file has none.
    let merchant: String
    /// `completed`, `pending`, `other`.
    let status: String
    /// The state as the file writes it («Отклонено»); empty when it has none.
    let statusLabel: String

    var id: String { externalId }

    /// `YYYY-MM-DD` of the bank's moment.
    var day: String { String(occurredAt.prefix(10)) }

    init(from decoder: any Decoder) throws {
        let raw = try [String: JSONValue](from: decoder)
        guard case let .string(externalId)? = raw["externalId"], !externalId.isEmpty,
              case let .string(occurredAt)? = raw["occurredAt"],
              case let .number(amount)? = raw["amountMinor"], let amountMinor = Int(exactly: amount), amountMinor > 0
        else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Not an operation"))
        }
        self.raw = raw
        self.externalId = externalId
        self.occurredAt = occurredAt
        self.amountMinor = amountMinor
        source = raw.string("source") ?? ""
        cardLast4 = raw.string("cardLast4")
        currency = raw.string("currency") ?? "UZS"
        isCredit = raw.string("direction") == "credit"
        kind = raw.string("kind") ?? "other"
        merchant = raw.string("merchant") ?? ""
        status = raw.string("status") ?? "completed"
        statusLabel = raw.string("statusLabel") ?? ""
    }

    func encode(to encoder: any Encoder) throws {
        try raw.encode(to: encoder)
    }
}

extension [String: JSONValue] {
    /// The string under `key`; `nil` for any other value or none.
    func string(_ key: String) -> String? {
        guard case let .string(value)? = self[key] else { return nil }
        return value
    }
}

/// A row of the file that did not become an operation: its number in the sheet and why (`no_date`, `no_amount`…).
struct StatementWarning: Decodable, Equatable, Sendable {
    let row: Int
    let code: String
}

/// The answer of `POST /api/statements/parse`: what one file holds.
struct ParsedStatement: Decodable, Equatable, Sendable {
    /// `tbc` or `payme`.
    let source: String
    let operations: [StatementOperation]
    let warnings: [StatementWarning]

    init(source: String, operations: [StatementOperation], warnings: [StatementWarning] = []) {
        self.source = source
        self.operations = operations
        self.warnings = warnings
    }

    private enum CodingKeys: String, CodingKey {
        case source, operations, warnings
    }

    /// An operation the phone cannot read is left out, not the whole file (`LossyList`); the warnings are only counted.
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        source = try container.decodeIfPresent(String.self, forKey: .source) ?? ""
        operations = try container.decode(LossyList<StatementOperation>.self, forKey: .operations).elements
        warnings = (try? container.decodeIfPresent(LossyList<StatementWarning>.self, forKey: .warnings))?.elements ?? []
    }
}
