import Foundation

/// One answer of `GET /api/sync` (`ios-offline-sync.md`, «Маршрут»): the changes after the phone's cursor, by number.
struct SyncPage: Decodable, Equatable, Sendable {
    let epoch: String
    /// On a page with more after it — the number of its last row; on the last one — the server's counter `S`.
    let cursor: Int
    let hasMore: Bool
    /// The copy cannot go on from the cursor: thrown away and loaded from 0.
    let reset: Bool
    let transactions: [CopyRecord]
    let accounts: [CopyAccount]
    let moves: [CopyMove]
    let categories: [CopyCategory]
    let deleted: [CopyDeletion]
    /// As `GET /api/settings`, whole.
    let settings: JSONValue?
    /// As `GET /api/rates/usd`, whole.
    let usdRate: JSONValue?
    /// Only on the last page: the server's balances and month totals of the same snapshot (#482 checks against them).
    let checks: JSONValue?

    private enum CodingKeys: String, CodingKey {
        case epoch, cursor, hasMore, reset, transactions, accounts, moves, categories, deleted, settings, usdRate, checks
    }

    init(
        epoch: String,
        cursor: Int,
        hasMore: Bool = false,
        reset: Bool = false,
        transactions: [CopyRecord] = [],
        accounts: [CopyAccount] = [],
        moves: [CopyMove] = [],
        categories: [CopyCategory] = [],
        deleted: [CopyDeletion] = [],
        settings: JSONValue? = nil,
        usdRate: JSONValue? = nil,
        checks: JSONValue? = nil
    ) {
        self.epoch = epoch
        self.cursor = cursor
        self.hasMore = hasMore
        self.reset = reset
        self.transactions = transactions
        self.accounts = accounts
        self.moves = moves
        self.categories = categories
        self.deleted = deleted
        self.settings = settings
        self.usdRate = usdRate
        self.checks = checks
    }

    /// A row the phone cannot read is left out of its list, as in «Записи» (`LossyList`): it would otherwise stop every
    /// synchronisation. The next full load brings it again.
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        epoch = try container.decode(String.self, forKey: .epoch)
        cursor = try container.decode(Int.self, forKey: .cursor)
        hasMore = try container.decodeIfPresent(Bool.self, forKey: .hasMore) ?? false
        reset = try container.decodeIfPresent(Bool.self, forKey: .reset) ?? false
        transactions = try container.decodeIfPresent(LossyList<CopyRecord>.self, forKey: .transactions)?.elements ?? []
        accounts = try container.decodeIfPresent(LossyList<CopyAccount>.self, forKey: .accounts)?.elements ?? []
        moves = try container.decodeIfPresent(LossyList<CopyMove>.self, forKey: .moves)?.elements ?? []
        categories = try container.decodeIfPresent(LossyList<CopyCategory>.self, forKey: .categories)?.elements ?? []
        deleted = try container.decodeIfPresent(LossyList<CopyDeletion>.self, forKey: .deleted)?.elements ?? []
        settings = try container.decodeIfPresent(JSONValue.self, forKey: .settings)
        usdRate = try container.decodeIfPresent(JSONValue.self, forKey: .usdRate)
        let checks = try container.decodeIfPresent(JSONValue.self, forKey: .checks)
        self.checks = checks == .null ? nil : checks
    }
}
