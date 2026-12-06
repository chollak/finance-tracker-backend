import Foundation

/// A field of `PUT /api/transactions/:id` an edit may change (`ios-offline-sync.md`, раздел 4).
enum EditField: String, Codable, CaseIterable, CodingKeyRepresentable, Sendable {
    case amountMinor, currency, accountId, type, semanticType, categoryId, needsReview, description, merchant, date
}

/// A field's value as the server compares it (FT-248): the amount in minor units, the day as written, no note,
/// merchant, account or category is `""`.
enum EditValue: Codable, Equatable, Sendable {
    case string(String)
    case int(Int)
    case bool(Bool)

    init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Int.self) {
            self = .int(value)
        } else {
            self = .string(try container.decode(String.self))
        }
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case let .string(value): try container.encode(value)
        case let .int(value): try container.encode(value)
        case let .bool(value): try container.encode(value)
        }
    }

    var string: String? {
        if case let .string(value) = self { return value }
        return nil
    }
}

/// The groups of fields the server writes only whole (раздел 4).
enum EditGroup: CaseIterable, Sendable {
    case money, kind, category, note, merchant, day

    var fields: [EditField] {
        switch self {
        case .money: [.amountMinor, .currency, .accountId]
        case .kind: [.type, .semanticType]
        case .category: [.categoryId, .needsReview]
        case .note: [.description]
        case .merchant: [.merchant]
        case .day: [.date]
        }
    }

    /// What `expected` carries for a change of the group: the category is checked with the record's type (a category
    /// belongs to a type), and a change of the kind with the category — the server would move it to «Другое» of the new
    /// type by itself and silently overwrite a category changed in the Mini App.
    var expected: [EditField] {
        switch self {
        case .category: fields + [.type]
        case .kind: fields + EditGroup.category.fields
        default: fields
        }
    }

    static func of(_ field: EditField) -> EditGroup {
        allCases.first { $0.fields.contains(field) }!
    }
}

/// An edit made over the copy: the new values and those the phone saw, group by group (раздел 4).
struct CopyEdit: Codable, Equatable, Sendable {
    /// Only the fields changed: the others never go and are never overwritten.
    var changes: [EditField: EditValue]
    /// Every field of every group changed, as the phone saw it — with the type for the category and the category for
    /// the kind.
    var expected: [EditField: EditValue]

    /// The edit of `changes` over the record as the phone shows it; `nil` when nothing differs from it.
    static func make(over seen: CopyRecord, changes: [EditField: EditValue]) -> CopyEdit? {
        let values = seen.editValues
        let changed = changes.filter { values[$0.key] != $0.value }
        return CopyEdit(changes: changed, expected: values).trimmed()
    }

    /// Two edits of one record, neither sent: one, with the values seen by the first and the values of the last (раздел
    /// 3, «Склейка»). `nil` when the last puts back what the first saw (A→B→A): nothing to change.
    func merged(with later: CopyEdit) -> CopyEdit? {
        CopyEdit(
            changes: changes.merging(later.changes) { $1 },
            expected: expected.merging(later.expected) { first, _ in first }
        ).trimmed()
    }

    /// A group whose new values all equal those seen is dropped; `expected` keeps only what the groups left need.
    private func trimmed() -> CopyEdit? {
        let groups = Set(changes.keys.map(EditGroup.of)).filter { group in
            group.fields.contains { field in changes[field].map { $0 != expected[field] } ?? false }
        }
        let kept = changes.filter { groups.contains(EditGroup.of($0.key)) }
        guard !kept.isEmpty else { return nil }
        let needed = Set(groups.flatMap(\.expected))
        return CopyEdit(changes: kept, expected: expected.filter { needed.contains($0.key) })
    }
}

extension CopyRecord {
    /// The record's values as the server compares them.
    var editValues: [EditField: EditValue] {
        [
            .amountMinor: .int(amountMinor),
            .currency: .string(currency),
            .accountId: .string(accountId ?? ""),
            .type: .string(type.rawValue),
            .semanticType: .string(semanticType),
            .categoryId: .string(categoryId ?? ""),
            .needsReview: .bool(needsReview),
            .description: .string(description),
            .merchant: .string(merchant ?? ""),
            .date: .string(date),
        ]
    }

    /// The record with an edit laid over it, as the screens show it before the server has it.
    func applying(_ changes: [EditField: EditValue]) -> CopyRecord {
        var record = self
        for (field, value) in changes {
            switch (field, value) {
            case let (.amountMinor, .int(amount)): record.amountMinor = amount
            case let (.currency, .string(currency)): record.currency = currency
            case let (.accountId, .string(account)): record.accountId = account.isEmpty ? nil : account
            case let (.type, .string(type)): record.type = Record.Kind(rawValue: type) ?? record.type
            case let (.semanticType, .string(semantic)): record.semanticType = semantic
            case let (.categoryId, .string(category)): record.categoryId = category.isEmpty ? nil : category
            case let (.needsReview, .bool(review)): record.needsReview = review
            case let (.description, .string(note)): record.description = note
            case let (.merchant, .string(merchant)): record.merchant = merchant.isEmpty ? nil : merchant
            case let (.date, .string(day)): record.date = day
            default: continue
            }
        }
        return record
    }
}

/// An edit, a deletion or «Вернуть» made over the copy, waiting in the queue next to the phrases (раздел 3). It goes
/// with the session of the sign-in, not the Shortcut token.
struct RecordOperation: Codable, Equatable, Identifiable, Sendable {
    enum Action: Codable, Equatable, Sendable {
        case edit(CopyEdit)
        case delete
        case restore
    }

    let id: UUID
    /// The server's id: only a record the server wrote can be edited — a phrase still in the queue is not one.
    let recordId: String
    /// The Telegram id of the copy it was made over: never sent with the session of another account.
    let owner: String
    var action: Action
    let queuedAt: Date
    var attempts = 0
    /// The deletion of a quick chip's record taken back while it may have been on the server (#655, `Capture.undone`).
    /// It outlives «Выйти» (#679): the record was written with the token, not the session, and would come back with the
    /// next synchronisation; it goes with the next sign-in of `owner`.
    var undoesChip = false
}

extension RecordOperation {
    // A file of a build before #679: no flag kept, so an ordinary operation
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(UUID.self, forKey: .id)
        recordId = try container.decode(String.self, forKey: .recordId)
        owner = try container.decode(String.self, forKey: .owner)
        action = try container.decode(Action.self, forKey: .action)
        queuedAt = try container.decode(Date.self, forKey: .queuedAt)
        attempts = try container.decode(Int.self, forKey: .attempts)
        undoesChip = try container.decodeIfPresent(Bool.self, forKey: .undoesChip) ?? false
    }
}

/// A field the server kept, changed elsewhere after the phone saw it (`conflicts` of `PUT` with `expected`).
struct EditConflict: Codable, Equatable, Sendable {
    let field: String
    let value: JSONValue?
}

/// What became of an operation the server did not do as asked, for the history's note (#483).
struct OperationNote: Codable, Equatable, Identifiable, Sendable {
    enum Kind: Codable, Equatable, Sendable {
        /// Written in part: these groups were changed elsewhere and kept.
        case conflict([EditConflict])
        /// Not done, with the reason in the words of «Записи» (`RecordsFailure.reason`): «запись уже удалена»…
        case rejected(String)
    }

    /// The operation's id.
    let id: UUID
    let recordId: String
    let kind: Kind
    let at: Date
    /// What the phone asked for: the note names it, and a conflict's «Поставить «Кафе»» asks for it again in one tap
    /// (#483). `nil` in a note of a build before it.
    var action: RecordOperation.Action?
}
