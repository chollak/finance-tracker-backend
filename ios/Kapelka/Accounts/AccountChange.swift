import Foundation

/// «Новый счёт» of «Настройки → Счета» (roadmap №6): `POST /api/accounts`. The balance is what is on it now — the
/// opening balance of today, not an income.
struct NewAccount: Encodable, Equatable, Sendable {
    /// `cash` or `card`.
    let kind: String
    let name: String
    /// `UZS` or `USD`.
    let currency: String
    let openingBalanceMinor: Int

    /// The server's `ACCOUNT_NAME_MAX_LENGTH`.
    static let nameLimit = 40

    /// The name as the server keeps it (`checkName`): trimmed, spaces collapsed, up to 40 characters; `nil` — nothing
    /// is left or it is too long.
    static func clean(_ name: String) -> String? {
        let words = name.split(whereSeparator: \.isWhitespace)
        let cleaned = words.joined(separator: " ")
        guard !cleaned.isEmpty, cleaned.count <= nameLimit else { return nil }
        return cleaned
    }

    /// Whole units typed (digits only, a leading minus for a debt on a card) → minor units; `nil` — not a number.
    static func minor(_ text: String) -> Int? {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        if trimmed.isEmpty { return 0 }
        let negative = trimmed.hasPrefix("-") || trimmed.hasPrefix("−")
        let digits = trimmed.filter(\.isNumber)
        guard !digits.isEmpty, digits.count <= 13, let whole = Int(digits) else { return nil }
        return (negative ? -whole : whole) * 100
    }
}

/// What `PATCH /api/accounts/:id` changes here: the name, hidden or shown.
struct AccountChange: Equatable, Sendable {
    var name: String?
    var isHidden: Bool?

    var isEmpty: Bool { name == nil && isHidden == nil }

    var body: Data {
        var fields: [String: Any] = [:]
        if let name { fields["name"] = name }
        if let isHidden { fields["isHidden"] = isHidden }
        return (try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])) ?? Data("{}".utf8)
    }
}

/// An account as «Счета» shows it: the copy's row and its balance as Home counts it.
struct AccountRow: Equatable, Identifiable, Sendable {
    let id: String
    var name: String
    let kind: String
    let currency: String
    var isHidden: Bool
    let sortOrder: Int
    /// `nil` — the copy has no balance for it yet (just added).
    let balanceMinor: Int?

    var kindName: String { kind == "cash" ? "Наличные" : "Карта" }
    var symbol: String { kind == "cash" ? "banknote" : "creditcard" }
}
