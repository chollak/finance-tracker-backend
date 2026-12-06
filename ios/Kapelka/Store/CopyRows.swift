import Foundation

/// A record of the copy (`records`, `ios-offline-sync.md`, раздел 1): the server's `transactions` row as `/api/sync`
/// gives it, without `originalText`, `originalParsing` and the category's name — the name comes from `categories`.
struct CopyRecord: Codable, Equatable, Identifiable, Sendable {
    let id: String
    var amountMinor: Int
    var type: Record.Kind
    /// `expense`, `income`, `transfer`…; the server's default is the record's `type`.
    var semanticType: String
    var needsReview: Bool
    var description: String
    /// `YYYY-MM-DD`; records from before FT-100 may keep a full moment.
    var date: String
    var merchant: String?
    var categoryId: String?
    var accountId: String?
    var currency: String
    var source: String?
    var clientId: String?
    var isArchived: Bool
    var createdAt: String?
    var updatedAt: String?
    /// Deleted softly (FT-105): kept, so «Вернуть» and a deletion in the Mini App arrive as a change of the row.
    var deletedAt: String?
    /// The change number of the row (`sync_seq`); 0 for a row the phone wrote itself before the server's came.
    var seq: Int

    var isDeleted: Bool { deletedAt != nil }
}

extension CopyRecord {
    /// The id, the amount, the direction and the day are required; the rest takes the server's defaults.
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        amountMinor = try container.decode(Int.self, forKey: .amountMinor)
        type = try container.decode(Record.Kind.self, forKey: .type)
        semanticType = try container.decodeIfPresent(String.self, forKey: .semanticType) ?? type.rawValue
        needsReview = try container.decodeIfPresent(Bool.self, forKey: .needsReview) ?? false
        description = try container.decodeIfPresent(String.self, forKey: .description) ?? ""
        date = try container.decode(String.self, forKey: .date)
        merchant = try container.decodeIfPresent(String.self, forKey: .merchant)
        categoryId = try container.decodeIfPresent(String.self, forKey: .categoryId)
        accountId = try container.decodeIfPresent(String.self, forKey: .accountId)
        currency = try container.decodeIfPresent(String.self, forKey: .currency) ?? "UZS"
        source = try container.decodeIfPresent(String.self, forKey: .source)
        clientId = try container.decodeIfPresent(String.self, forKey: .clientId)
        isArchived = try container.decodeIfPresent(Bool.self, forKey: .isArchived) ?? false
        createdAt = try container.decodeIfPresent(String.self, forKey: .createdAt)
        updatedAt = try container.decodeIfPresent(String.self, forKey: .updatedAt)
        deletedAt = try container.decodeIfPresent(String.self, forKey: .deletedAt)
        // A record of `PUT` or `restore` has no number: the next page brings it
        seq = try container.decodeIfPresent(Int.self, forKey: .seq) ?? 0
    }
}

/// An account of the copy: all of `GET /api/accounts` but `balanceMinor`, which the phone counts (#482).
struct CopyAccount: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    /// `cash` or `card`.
    let kind: String
    let currency: String
    let openingBalanceMinor: Int
    let openingDate: String
    let openingAt: String?
    let isHidden: Bool
    let sortOrder: Int
    let seq: Int
}

extension CopyAccount {
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decode(String.self, forKey: .name)
        kind = try container.decodeIfPresent(String.self, forKey: .kind) ?? "card"
        currency = try container.decodeIfPresent(String.self, forKey: .currency) ?? "UZS"
        openingBalanceMinor = try container.decodeIfPresent(Int.self, forKey: .openingBalanceMinor) ?? 0
        openingDate = try container.decode(String.self, forKey: .openingDate)
        openingAt = try container.decodeIfPresent(String.self, forKey: .openingAt)
        isHidden = try container.decodeIfPresent(Bool.self, forKey: .isHidden) ?? false
        sortOrder = try container.decodeIfPresent(Int.self, forKey: .sortOrder) ?? 0
        seq = try container.decode(Int.self, forKey: .seq)
    }

    /// The server's order (#500): `sortOrder`, then the moment each was made (`findByUserId`). The copy has no such
    /// moment, but `checks.accounts` lists every account in that order, from the same snapshot as the rows. One the
    /// checks do not list comes after the listed ones of its `sortOrder`, by id.
    static func inServerOrder(_ accounts: [CopyAccount], listed: [String]) -> [CopyAccount] {
        let position = Dictionary(listed.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        return accounts.sorted { left, right in
            if left.sortOrder != right.sortOrder { return left.sortOrder < right.sortOrder }
            switch (position[left.id], position[right.id]) {
            case let (first?, second?): return first < second
            case (.some, nil): return true
            case (nil, .some): return false
            case (nil, nil): return left.id < right.id
            }
        }
    }

    /// The ids of `checks.accounts`, in its order; none without checks.
    static func listed(in checks: JSONValue?) -> [String] {
        guard case let .object(object)? = checks, case let .array(accounts)? = object["accounts"] else { return [] }
        return accounts.compactMap { account in
            guard case let .object(fields) = account, case let .string(id)? = fields["id"] else { return nil }
            return id
        }
    }
}

/// The copy as the last synchronisation left it (`LocalStore.asSynced`): what the check counts against its `checks`.
struct SyncedCopy: Sendable {
    /// The account the copy is of (`meta.owner`): the server numbers the check finds are of it (#528).
    let owner: String?
    let checks: JSONValue?
    let accounts: [CopyAccount]
    let records: [CopyRecord]
    let moves: [CopyMove]
    let usdRate: JSONValue?
}

/// A move between accounts or a balance set by hand (FT-104), deleted ones too.
struct CopyMove: Codable, Equatable, Identifiable, Sendable {
    let id: String
    /// `transfer`, `exchange` or `adjustment`.
    let kind: String
    let fromAccountId: String?
    let toAccountId: String
    let fromAmountMinor: Int?
    let toAmountMinor: Int
    let dealRateMinor: Int?
    let cbuRateMinor: Int?
    let date: String
    let note: String?
    let createdAt: String?
    let deletedAt: String?
    let seq: Int
}

/// A category of the user (FT-099), hidden ones too.
struct CopyCategory: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let type: Record.Kind
    let name: String
    let color: String
    let isHidden: Bool
    let isOther: Bool
    let sortOrder: Int
    let presetKey: String?
    let seq: Int
    /// The category it sits inside («Семья → Жена»); `nil` for a top-level one. One level only.
    var parentId: String? = nil
}

extension CopyCategory {
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        type = try container.decode(Record.Kind.self, forKey: .type)
        name = try container.decode(String.self, forKey: .name)
        color = try container.decodeIfPresent(String.self, forKey: .color) ?? "mist"
        isHidden = try container.decodeIfPresent(Bool.self, forKey: .isHidden) ?? false
        isOther = try container.decodeIfPresent(Bool.self, forKey: .isOther) ?? false
        sortOrder = try container.decodeIfPresent(Int.self, forKey: .sortOrder) ?? 0
        presetKey = try container.decodeIfPresent(String.self, forKey: .presetKey)
        seq = try container.decode(Int.self, forKey: .seq)
        parentId = try container.decodeIfPresent(String.self, forKey: .parentId)
    }
}

/// A row removed for good on the server (`sync_tombstones`): it leaves the copy.
struct CopyDeletion: Codable, Equatable, Sendable {
    /// `transaction`, `account`, `move` or `category`.
    let entity: String
    let id: String
    let seq: Int
}

/// What the copy keeps besides the rows (`meta`, раздел 1).
struct CopyMeta: Equatable, Sendable {
    /// The number up to which the phone has everything; 0 — nothing yet.
    var cursor = 0
    /// The server database's id: a copy without one has never been answered by `/api/sync` — then there is no copy,
    /// and the phone edits only with a connection (раздел 3).
    var epoch: String?
    /// Whose the copy is: the Telegram id of the session (`GET /api/auth/session`).
    var owner: String?
    /// The end of the last whole synchronisation (its last page).
    var syncedAt: Date?

    var hasCopy: Bool { epoch != nil }
}

/// A JSON value kept as it came: the settings, the rate and the checks are stored whole (раздел 1).
enum JSONValue: Codable, Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case let .bool(value): try container.encode(value)
        case let .number(value): try container.encode(value)
        case let .string(value): try container.encode(value)
        case let .array(value): try container.encode(value)
        case let .object(value): try container.encode(value)
        }
    }

    /// The value as JSON text, for a `TEXT` column.
    var text: String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return (try? encoder.encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? "null"
    }

    init?(text: String?) {
        guard let text, let value = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) else { return nil }
        self = value
    }
}
