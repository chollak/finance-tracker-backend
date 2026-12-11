import Foundation

/// What the user said about a row of «Нужен ответ».
enum StatementAnswer: Equatable, Sendable {
    /// A spending or an income of `categoryId`, on `accountId` — the card's account, or the one chosen for a row whose
    /// card has none or is in another currency.
    case record(type: Record.Kind, categoryId: String, accountId: String)
    /// A move between the card's account and `otherAccountId`: to it for a debit, from it for a credit.
    case move(otherAccountId: String)
    /// Not written: the row repeats one of the bank's statement (`maybe_bank_copy`), or the user knows it is written
    /// otherwise — a row of «Нужен ответ» or of «Новые» (#643).
    case skip

    /// The accounts the answer writes to: they must stay visible and in сум until the commit.
    var accountIds: [String] {
        switch self {
        case let .record(_, _, accountId): [accountId]
        case let .move(other): [other]
        case .skip: []
        }
    }
}

/// The user's changes over the review: another category for a new row, the answers to the questions.
struct StatementDecisions: Equatable, Sendable {
    /// `externalId` of a row of «Новые» → the category chosen instead of the guessed one.
    var categories: [String: String] = [:]
    /// `externalId` of a row of «Нужен ответ» → the answer; of a row of «Новые» — only `.skip`.
    var answers: [String: StatementAnswer] = [:]
    /// `externalId` → the user's comment («сидел с коллегами», #712): the record's or the move's note.
    var notes: [String: String] = [:]

    /// The comment of a row as it is written: trimmed, at most the server's limit; `nil` when empty.
    func note(_ externalId: String) -> String? {
        guard let text = notes[externalId]?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
            return nil
        }
        return StatementCommitPlan.cut(text)
    }

    /// What still holds when the review is asked again — back to the files and «Проверить» (#639): another category
    /// and «Не записывать» of a row still new and of the same type; the answer of a question still asked for the same
    /// reason on the same account. A row that moved to another group, or whose card got another account, is asked anew.
    func carried(from old: StatementReview, to new: StatementReview) -> StatementDecisions {
        let oldNew = Dictionary(old.new.map { ($0.operation.externalId, $0) }) { first, _ in first }
        let oldAsk = Dictionary(old.ask.map { ($0.operation.externalId, $0) }) { first, _ in first }
        var kept = StatementDecisions()
        for item in new.new {
            let id = item.operation.externalId
            guard let before = oldNew[id], before.type == item.type else { continue }
            kept.categories[id] = categories[id]
            kept.notes[id] = notes[id]
            if answers[id] == .skip { kept.answers[id] = .skip }
        }
        for item in new.ask {
            let id = item.operation.externalId
            guard let before = oldAsk[id], before.reason == item.reason, before.accountId == item.accountId else { continue }
            kept.answers[id] = answers[id]
            kept.notes[id] = notes[id]
        }
        return kept
    }
}

/// The body of `POST /api/statements/commit` (#626).
struct StatementCommitBody: Encodable, Equatable, Sendable {
    struct Record: Encodable, Equatable, Sendable {
        let externalId: String
        let type: Kapelka.Record.Kind
        let amountMinor: Int
        let accountId: String
        let categoryId: String
        let occurredAt: String
        let merchant: String?
        let note: String?
    }

    struct Move: Encodable, Equatable, Sendable {
        let externalIds: [String]
        let fromAccountId: String
        let toAccountId: String
        let amountMinor: Int
        let occurredAt: String
        let note: String?
    }

    /// «Уже есть» the user accepted (#919): the server keeps the pair, so the record found closes no other operation of a
    /// later statement — a purchase of the same amount a day later used to find yesterday's record.
    struct Matched: Encodable, Equatable, Sendable {
        let externalId: String
        /// `record` or `move`.
        let kind: String
        let targetId: String
    }

    var records: [Record] = []
    var moves: [Move] = []
    var matched: [Matched] = []

    /// What is written: «Записать N».
    var count: Int { records.count + moves.count }
    /// Nothing to send, not even the pairs of «Уже есть».
    var isEmpty: Bool { count == 0 && matched.isEmpty }

    /// Without the item that names `externalId`: the server answered that the operation was taken otherwise before (409).
    func removing(_ externalId: String) -> StatementCommitBody {
        StatementCommitBody(
            records: records.filter { $0.externalId != externalId },
            moves: moves.filter { !$0.externalIds.contains(externalId) },
            matched: matched.filter { $0.externalId != externalId }
        )
    }

    /// Only the pairs of «Уже есть»: sent when «Закрыть» leaves nothing to write.
    var matchedOnly: StatementCommitBody { StatementCommitBody(matched: matched) }
}

/// Builds the commit from the review and the user's answers (`statement-import.md`, «Запись принятого»): every row of
/// «Новые» with its category, every move of «Переводы между счетами», every answered question. Nothing else: «Уже есть»,
/// «Пропущено» and a row the user left out («Не записывать») stay out, an unanswered question waits for the next load.
enum StatementCommitPlan {
    /// The server's limit on records and moves in one request (`COMMIT_MAX_ITEMS`).
    static let maxItems = 2000
    /// The server's limit on a merchant (`COMMIT_TEXT_MAX_LENGTH`); a bank's line may be longer.
    static let textLimit = 200

    static func body(_ review: StatementReview, _ decisions: StatementDecisions) -> StatementCommitBody {
        var body = StatementCommitBody()
        // Found by time or by day — one found by its id is in the server's journal already
        for item in review.already where item.matchedBy != "external_id" {
            guard let targetId = item.targetId, item.matchKind == "record" || item.matchKind == "move" else { continue }
            body.matched.append(.init(externalId: item.operation.externalId, kind: item.matchKind, targetId: targetId))
        }
        for item in review.new where decisions.answers[item.operation.externalId] != .skip {
            body.records.append(record(
                item.operation, type: item.type, accountId: item.accountId,
                categoryId: decisions.categories[item.operation.externalId] ?? item.category.id,
                note: decisions.note(item.operation.externalId)
            ))
        }
        for item in review.transfer {
            body.moves.append(StatementCommitBody.Move(
                externalIds: item.operations.map(\.externalId), fromAccountId: item.fromAccountId,
                toAccountId: item.toAccountId, amountMinor: item.amountMinor, occurredAt: item.occurredAt, note: nil
            ))
        }
        for item in review.ask {
            let operation = item.operation
            switch decisions.answers[operation.externalId] {
            case let .record(type, categoryId, accountId)?:
                body.records.append(record(
                    operation, type: type, accountId: accountId, categoryId: categoryId,
                    note: decisions.note(operation.externalId)
                ))
            case let .move(other)?:
                guard let own = item.accountId, own != other else { continue }
                body.moves.append(StatementCommitBody.Move(
                    externalIds: [operation.externalId],
                    fromAccountId: operation.isCredit ? other : own,
                    toAccountId: operation.isCredit ? own : other,
                    amountMinor: operation.amountMinor, occurredAt: operation.occurredAt,
                    note: decisions.note(operation.externalId)
                ))
            case .skip?, nil:
                continue
            }
        }
        return body
    }

    /// Requests of at most `maxItems` each, records first: a year of three cards is a few thousand operations. Each
    /// request is written whole or not at all, and a repeat writes nothing twice, so the parts may go one by one.
    static func chunks(_ body: StatementCommitBody, max: Int = maxItems) -> [StatementCommitBody] {
        let items = body.records.map { Item.record($0) } + body.moves.map { Item.move($0) } + body.matched.map { Item.matched($0) }
        return stride(from: 0, to: items.count, by: max).map { start in
            let part = items[start..<min(start + max, items.count)]
            return StatementCommitBody(
                records: part.compactMap { if case let .record(record) = $0 { record } else { nil } },
                moves: part.compactMap { if case let .move(move) = $0 { move } else { nil } },
                matched: part.compactMap { if case let .matched(match) = $0 { match } else { nil } }
            )
        }
    }

    private enum Item {
        case record(StatementCommitBody.Record)
        case move(StatementCommitBody.Move)
        case matched(StatementCommitBody.Matched)
    }

    private static func record(
        _ operation: StatementOperation, type: Record.Kind, accountId: String, categoryId: String, note: String?
    ) -> StatementCommitBody.Record {
        let merchant = operation.merchant.trimmingCharacters(in: .whitespacesAndNewlines)
        return StatementCommitBody.Record(
            externalId: operation.externalId, type: type, amountMinor: operation.amountMinor, accountId: accountId,
            categoryId: categoryId, occurredAt: operation.occurredAt,
            merchant: merchant.isEmpty ? nil : cut(merchant), note: note
        )
    }

    /// The server counts JavaScript's length — UTF-16 units — so a letter outside the basic plane counts twice.
    static func cut(_ text: String) -> String {
        var kept = ""
        for character in text {
            guard kept.utf16.count + character.utf16.count <= textLimit else { break }
            kept.append(character)
        }
        return kept
    }
}
