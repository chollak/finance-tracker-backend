import Foundation

/// The answer of `POST /api/statements/review` (#625): every operation in exactly one group. Read leniently — a field
/// missing takes its empty value, an element the phone cannot read is left out of its group (`LossyList`), and a reason
/// or a source this build does not know stays a string: the screen names it in general words.
struct StatementReview: Decodable, Equatable, Sendable {
    /// The category the server guessed for a new operation (`by`: `lesson`, `history`, `kind`); `sure: false` is «Кафе?».
    struct Category: Decodable, Equatable, Sendable {
        let id: String
        let name: String
        let color: String
        let sure: Bool

        init(id: String, name: String, color: String = "mist", sure: Bool = true) {
            self.id = id
            self.name = name
            self.color = color
            self.sure = sure
        }

        private enum CodingKeys: String, CodingKey {
            case id, name, color, sure
        }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            id = try container.decode(String.self, forKey: .id)
            name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
            color = (try? container.decodeIfPresent(String.self, forKey: .color)) ?? "mist"
            sure = (try? container.decodeIfPresent(Bool.self, forKey: .sure)) ?? false
        }
    }

    /// Already in Kapelka: a record or a move, found by time, by day or by an earlier load (`external_id`).
    struct Already: Decodable, Equatable, Sendable {
        let operation: StatementOperation
        let accountId: String?
        /// `record` or `move`.
        let matchKind: String
        /// `apple_pay`, `telegram`…; `nil` for a move, and for a record written by an earlier load and deleted since.
        let source: String?
        /// `time`, `day` or `external_id`.
        let matchedBy: String
        /// The record's or the move's id; `nil` from a server that did not send it.
        let targetId: String?

        /// «Записано раньше, удалено» (`statement-import.md`, «Порядок», 2): the journal holds it, the record is gone.
        var isDeletedSince: Bool { matchKind == "record" && matchedBy == "external_id" && source == nil }

        private enum CodingKeys: String, CodingKey {
            case operation, accountId, match
        }

        private struct Match: Decodable {
            let id: String?
            let kind: String?
            let source: String?
            let by: String?
        }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            operation = try container.decode(StatementOperation.self, forKey: .operation)
            accountId = try? container.decodeIfPresent(String.self, forKey: .accountId)
            let match = try? container.decodeIfPresent(Match.self, forKey: .match)
            matchKind = match?.kind ?? "record"
            source = match?.source
            matchedBy = match?.by ?? "time"
            targetId = match?.id
        }
    }

    /// New, with the category guessed.
    struct New: Decodable, Equatable, Sendable {
        let operation: StatementOperation
        let accountId: String
        let type: Record.Kind
        let category: Category
    }

    /// A move between two of the user's accounts: a pair of rows, a cash withdrawal or a deposit transfer.
    struct Transfer: Decodable, Equatable, Sendable {
        let operations: [StatementOperation]
        let fromAccountId: String
        let toAccountId: String
        let amountMinor: Int
        let currency: String
        let occurredAt: String
        /// `pair`, `cash_withdrawal`, `deposit`.
        let reason: String

        private enum CodingKeys: String, CodingKey {
            case operations, fromAccountId, toAccountId, amountMinor, currency, occurredAt, reason
        }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            operations = try container.decode([StatementOperation].self, forKey: .operations)
            fromAccountId = try container.decode(String.self, forKey: .fromAccountId)
            toAccountId = try container.decode(String.self, forKey: .toAccountId)
            amountMinor = try container.decode(Int.self, forKey: .amountMinor)
            currency = try container.decodeIfPresent(String.self, forKey: .currency) ?? "UZS"
            occurredAt = try container.decodeIfPresent(String.self, forKey: .occurredAt)
                ?? operations.first?.occurredAt ?? ""
            reason = (try? container.decodeIfPresent(String.self, forKey: .reason)) ?? "pair"
            guard !operations.isEmpty else {
                throw DecodingError.dataCorruptedError(forKey: .operations, in: container, debugDescription: "No operations")
            }
        }
    }

    /// The user is asked: `card_transfer`, `no_category`, `no_account`, `no_counterpart`, `currency`, `unknown_kind`,
    /// `maybe_bank_copy` — or a reason of a newer server.
    struct Ask: Decodable, Equatable, Sendable {
        let operation: StatementOperation
        let accountId: String?
        let reason: String
        /// A category to start the question with.
        let category: Category?

        private enum CodingKeys: String, CodingKey {
            case operation, accountId, reason, category
        }

        init(operation: StatementOperation, accountId: String?, reason: String, category: Category? = nil) {
            self.operation = operation
            self.accountId = accountId
            self.reason = reason
            self.category = category
        }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            operation = try container.decode(StatementOperation.self, forKey: .operation)
            accountId = try? container.decodeIfPresent(String.self, forKey: .accountId)
            reason = (try? container.decodeIfPresent(String.self, forKey: .reason)) ?? "unknown_kind"
            category = try? container.decodeIfPresent(Category.self, forKey: .category)
        }
    }

    /// Left out: `pending`, `not_completed`, `bank_statement_copy`, `duplicate`.
    struct Skip: Decodable, Equatable, Sendable {
        let operation: StatementOperation
        let reason: String
    }

    /// The count and the sums of a group, minor units of сум: what the group's heading says.
    struct Group: Decodable, Equatable, Sendable {
        var count = 0
        var debitMinor = 0
        var creditMinor = 0
        /// `already` only: where the records found came from.
        var sources: [String] = []

        init(count: Int = 0, debitMinor: Int = 0, creditMinor: Int = 0, sources: [String] = []) {
            self.count = count
            self.debitMinor = debitMinor
            self.creditMinor = creditMinor
            self.sources = sources
        }

        private enum CodingKeys: String, CodingKey {
            case count, debitMinor, creditMinor, sources
        }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            count = (try? container.decodeIfPresent(Int.self, forKey: .count)) ?? 0
            debitMinor = (try? container.decodeIfPresent(Int.self, forKey: .debitMinor)) ?? 0
            creditMinor = (try? container.decodeIfPresent(Int.self, forKey: .creditMinor)) ?? 0
            sources = (try? container.decodeIfPresent([String?].self, forKey: .sources))?.compactMap { $0 } ?? []
        }
    }

    /// The numbers of the screen's headings, taken as the server counts them (#636 changes how `already` counts).
    struct Summary: Decodable, Equatable, Sendable {
        var operations = 0
        var from: String?
        var to: String?
        var already = Group()
        var new = Group()
        var transfer = Group()
        var ask = Group()
        var skip = Group()

        init() {}

        private enum CodingKeys: String, CodingKey {
            case operations, from, to, already, new, transfer, ask, skip
        }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            operations = (try? container.decodeIfPresent(Int.self, forKey: .operations)) ?? 0
            from = try? container.decodeIfPresent(String.self, forKey: .from)
            to = try? container.decodeIfPresent(String.self, forKey: .to)
            already = (try? container.decodeIfPresent(Group.self, forKey: .already)) ?? Group()
            new = (try? container.decodeIfPresent(Group.self, forKey: .new)) ?? Group()
            transfer = (try? container.decodeIfPresent(Group.self, forKey: .transfer)) ?? Group()
            ask = (try? container.decodeIfPresent(Group.self, forKey: .ask)) ?? Group()
            skip = (try? container.decodeIfPresent(Group.self, forKey: .skip)) ?? Group()
        }
    }

    var already: [Already] = []
    var new: [New] = []
    var transfer: [Transfer] = []
    var ask: [Ask] = []
    var skip: [Skip] = []
    var summary = Summary()

    init() {}

    private enum CodingKeys: String, CodingKey {
        case already, new, transfer, ask, skip, summary
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        already = try Self.group(container, .already)
        new = try Self.group(container, .new)
        transfer = try Self.group(container, .transfer)
        ask = try Self.group(container, .ask)
        skip = try Self.group(container, .skip)
        summary = (try? container.decodeIfPresent(Summary.self, forKey: .summary)) ?? Summary()
    }

    private static func group<Element: Decodable>(
        _ container: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys
    ) throws -> [Element] {
        try container.decodeIfPresent(LossyList<Element>.self, forKey: key)?.elements ?? []
    }
}

/// The answer of `POST /api/statements/commit` (#626): only what «Готово» shows.
struct StatementCommitted: Decodable, Equatable, Sendable {
    struct Total: Decodable, Equatable, Sendable {
        var count = 0
        var amountMinor = 0

        init(count: Int = 0, amountMinor: Int = 0) {
            self.count = count
            self.amountMinor = amountMinor
        }

        private enum CodingKeys: String, CodingKey {
            case count, amountMinor
        }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            count = (try? container.decodeIfPresent(Int.self, forKey: .count)) ?? 0
            amountMinor = (try? container.decodeIfPresent(Int.self, forKey: .amountMinor)) ?? 0
        }
    }

    /// An adjustment of the account written after an operation the commit wrote had happened (#976): the balance typed
    /// then already held it, so it may count twice now.
    struct EarlierAdjustment: Decodable, Equatable, Sendable, Identifiable {
        let id: String
        /// `YYYY-MM-DD`.
        let date: String
        /// The signed difference it wrote.
        let amountMinor: Int
    }

    /// An account named in the request with its balance after it.
    struct Account: Decodable, Equatable, Sendable, Identifiable {
        let id: String
        let name: String
        let currency: String
        let balanceMinor: Int
        /// Newest first; none from a server before #976.
        let earlierAdjustments: [EarlierAdjustment]

        init(id: String, name: String, currency: String = "UZS", balanceMinor: Int, earlierAdjustments: [EarlierAdjustment] = []) {
            self.id = id
            self.name = name
            self.currency = currency
            self.balanceMinor = balanceMinor
            self.earlierAdjustments = earlierAdjustments
        }

        private enum CodingKeys: String, CodingKey {
            case id, name, currency, balanceMinor, earlierAdjustments
        }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            id = try container.decode(String.self, forKey: .id)
            name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
            currency = try container.decodeIfPresent(String.self, forKey: .currency) ?? "UZS"
            balanceMinor = try container.decode(Int.self, forKey: .balanceMinor)
            earlierAdjustments = (try? container.decodeIfPresent(LossyList<EarlierAdjustment>.self, forKey: .earlierAdjustments))?
                .elements ?? []
        }
    }

    var writtenRecords = 0
    var writtenMoves = 0
    var expense = Total()
    var income = Total()
    var moves = Total()
    var accounts: [Account] = []

    init() {}

    private enum CodingKeys: String, CodingKey {
        case written, summary, accounts
    }

    private struct Written: Decodable {
        let records: Int?
        let moves: Int?
    }

    private struct Summary: Decodable {
        let expense: Total?
        let income: Total?
        let moves: Total?
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let written = try? container.decodeIfPresent(Written.self, forKey: .written)
        writtenRecords = written?.records ?? 0
        writtenMoves = written?.moves ?? 0
        let summary = try? container.decodeIfPresent(Summary.self, forKey: .summary)
        expense = summary?.expense ?? Total()
        income = summary?.income ?? Total()
        moves = summary?.moves ?? Total()
        accounts = (try? container.decodeIfPresent(LossyList<Account>.self, forKey: .accounts))?.elements ?? []
    }

    /// Several requests of one commit (`StatementCommitPlan.chunks`): sums added, an account's last balance kept.
    func adding(_ other: StatementCommitted) -> StatementCommitted {
        var sum = self
        sum.writtenRecords += other.writtenRecords
        sum.writtenMoves += other.writtenMoves
        sum.expense = Total(count: expense.count + other.expense.count,
                            amountMinor: expense.amountMinor + other.expense.amountMinor)
        sum.income = Total(count: income.count + other.income.count, amountMinor: income.amountMinor + other.income.amountMinor)
        sum.moves = Total(count: moves.count + other.moves.count, amountMinor: moves.amountMinor + other.moves.amountMinor)
        let later = Dictionary(other.accounts.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        // The last balance; the adjustments of every part — each part names those after its own first operation
        let kept = accounts.map { account in
            guard let last = later[account.id] else { return account }
            let adjustments = last.earlierAdjustments
                + account.earlierAdjustments.filter { earlier in !last.earlierAdjustments.contains { $0.id == earlier.id } }
            return Account(
                id: last.id, name: last.name, currency: last.currency, balanceMinor: last.balanceMinor,
                earlierAdjustments: adjustments
            )
        }
        sum.accounts = kept + other.accounts.filter { account in !kept.contains { $0.id == account.id } }
        return sum
    }
}
