import Foundation

/// The server's answer for a sent record (`data` of `POST /api/quick-capture` and `/payment`,
/// `docs/QUICK_CAPTURE_API.md`): the ack the screens show and, since FT-255, what was written, record by record — what
/// the haptics, the notices, «!» and the card of FT-251…FT-254 are built on.
struct CaptureReply: Codable, Equatable, Sendable {
    let status: CaptureStatus
    let title: String
    let summary: String
    /// The records the server wrote (`transactions`), in its order; none in a file from before FT-255.
    let records: [CapturedRecord]
    /// What the phrase named without an amount: nothing was written for it (FT-123).
    let withoutAmount: [CapturedWithoutAmount]
    /// What the server refused to write, with why (#299, #558): «машина» over the limit. None in a file from before.
    let notWritten: [CapturedNotWritten]
    /// The answer to a repeat of the `clientId` (FT-106). The queue sends a record again only when the first answer
    /// was lost (a timeout, the PC asleep), so there is no earlier answer on the phone. The server reads a repeat from
    /// the database, which keeps neither the account's name, nor the assumptions, nor what was named without an
    /// amount, nor what was refused: they come empty, and FT-252 and FT-254 take that for «нет данных», not for «не было».
    let repeated: Bool
    /// The phrase was a command over past records (#896): nothing written, the assistant answered — with what it offers.
    var assistant: CaptureAssistant? = nil

    init(
        status: CaptureStatus,
        title: String,
        summary: String,
        records: [CapturedRecord] = [],
        withoutAmount: [CapturedWithoutAmount] = [],
        notWritten: [CapturedNotWritten] = [],
        repeated: Bool = false,
        assistant: CaptureAssistant? = nil
    ) {
        self.status = status
        self.title = title
        self.summary = summary
        self.records = records
        self.withoutAmount = withoutAmount
        self.notWritten = notWritten
        self.repeated = repeated
        self.assistant = assistant
    }

    // A file from before FT-255 has the ack alone: the rest takes «nothing written»
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        status = try container.decode(CaptureStatus.self, forKey: .status)
        title = try container.decode(String.self, forKey: .title)
        summary = try container.decode(String.self, forKey: .summary)
        records = container.lenientList(CapturedRecord.self, forKey: .records)
        withoutAmount = container.lenientList(CapturedWithoutAmount.self, forKey: .withoutAmount)
        notWritten = container.lenientList(CapturedNotWritten.self, forKey: .notWritten)
        repeated = (try? container.decodeIfPresent(Bool.self, forKey: .repeated)) ?? false
        assistant = try? container.decodeIfPresent(CaptureAssistant.self, forKey: .assistant)
    }
}

/// `assistant` of the answer (#896, `CaptureAssistantReply`): the assistant's words and its buttons — a confirmation,
/// records to choose from, or «Отменить» of a change it made. The actions go back to `POST /api/ask/apply` as they came.
struct CaptureAssistant: Codable, Equatable, Sendable {
    let answer: String
    var done: AssistantDone?
    var confirm: AssistantChoice?
    var choices: [AssistantChoice]?

    init(answer: String, done: AssistantDone? = nil, confirm: AssistantChoice? = nil, choices: [AssistantChoice]? = nil) {
        self.answer = answer
        self.done = done
        self.confirm = confirm
        self.choices = choices
    }

    init(_ answer: AskAnswer) {
        self.init(answer: answer.answer, done: answer.done, confirm: answer.confirm, choices: answer.choices)
    }
}

/// `status` of the answer: written, written with a record to look at, or nothing found in the phrase. Kept in the queue's
/// file as the server's own string, so a file written before the enum reads the same.
enum CaptureStatus: String, Codable, Equatable, Sendable {
    case saved
    case needsReview = "needs_review"
    /// The server found no amount or operation: it wrote nothing.
    case noTransaction = "no_transaction"

    /// A value this build does not know is read as `saved`: the server took the record, and it is not sent again.
    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = CaptureStatus(rawValue: raw) ?? .saved
    }
}

/// One record the server wrote (`CapturedTransaction` of the answer), as the queue keeps it (FT-255).
struct CapturedRecord: Codable, Equatable, Sendable {
    /// The record's id: «Записи» show, delete and change it by it.
    let id: String
    /// Income «+», expense «−».
    let type: Record.Kind
    /// Integer hundredths of `currency` (FT-097).
    let amountMinor: Int
    /// `UZS` or `USD` (FT-103).
    let currency: String
    /// The user's category the record went to (FT-099): a record of «Записи» with another one was changed since.
    let categoryId: String?
    /// The category's name when it was written.
    let category: String
    /// The account the record went to (FT-103); a repeat has it too, so the account can be named from
    /// `GET /api/accounts`.
    let accountId: String?
    /// The account's name when it was written; `nil` on a repeat (FT-106).
    let accountName: String?
    /// The note: «хлеб», «бензин»; the merchant for a payment. Empty when there is none.
    let description: String
    /// «Проверить»: the parse was unsure.
    let needsReview: Bool
    /// What the parse took for granted (FT-103); none on a repeat.
    let assumptions: [CaptureAssumption]
    /// When the record was deleted on the server: only a repeat after the deletion says so (FT-106). The record is
    /// kept, not dropped, so the id still names it — for «Удалено» and «Вернуть» (FT-221) — and a phrase whose records
    /// are all deleted does not look like «не нашёл операцию».
    let deletedAt: String?
    /// The record's day, its meaning and its merchant (#481): what the copy needs to show the record before the next
    /// synchronisation brings it; `nil` in a file from before.
    var date: String? = nil
    var semanticType: String? = nil
    var merchant: String? = nil

    var isDeleted: Bool { deletedAt != nil }
}

extension CapturedRecord {
    /// The id, the direction and the amount are required: a record without them is left out of the answer rather
    /// than kept with a made-up amount. The rest takes the server's own defaults.
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        type = try container.decode(Record.Kind.self, forKey: .type)
        amountMinor = try container.decode(Int.self, forKey: .amountMinor)
        currency = try container.decodeIfPresent(String.self, forKey: .currency) ?? "UZS"
        categoryId = try container.decodeIfPresent(String.self, forKey: .categoryId)
        category = try container.decodeIfPresent(String.self, forKey: .category) ?? ""
        accountId = try container.decodeIfPresent(String.self, forKey: .accountId)
        accountName = try container.decodeIfPresent(String.self, forKey: .accountName)
        description = try container.decodeIfPresent(String.self, forKey: .description) ?? ""
        needsReview = try container.decodeIfPresent(Bool.self, forKey: .needsReview) ?? false
        assumptions = container.lenientList(CaptureAssumption.self, forKey: .assumptions)
        deletedAt = try container.decodeIfPresent(String.self, forKey: .deletedAt)
        date = try? container.decodeIfPresent(String.self, forKey: .date)
        semanticType = try? container.decodeIfPresent(String.self, forKey: .semanticType)
        merchant = try? container.decodeIfPresent(String.self, forKey: .merchant)
    }
}

/// What the parse took for granted (`assumptions` of a record, `docs/pastel/api.md`, «Догадки разбора»), kept in the
/// server's own shape: `kind` and its fields.
enum CaptureAssumption: Codable, Equatable, Sendable {
    /// «45» read as 45 000: as written, and the amount in whole сум.
    case thousands(written: String, amount: Int)
    /// A category no word of the record names: the AI's choice or «Другое» (FT-138).
    case category(name: String)
    /// The account the record went to, and why that one.
    case account(name: String, reason: AccountReason)
    /// Dollars kept on a сум account (FT-103).
    case currency(code: String, reason: CurrencyReason)

    enum AccountReason: String, Codable, Sendable {
        /// Named by the phrase («нал», «с Humo»), or the card's account for a payment.
        case hint
        /// None named: the default account.
        case byDefault = "default"
    }

    enum CurrencyReason: String, Codable, Sendable {
        /// No dollar account: the record waits for a look.
        case noUsdAccount = "no_usd_account"
    }

    private enum CodingKeys: String, CodingKey {
        case kind
        case written
        case amount
        case name
        case reason
        case currency
    }

    /// A kind or a reason this build does not know fails, and the list leaves that one out (`LossyList`).
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        switch kind {
        case "thousands":
            self = .thousands(
                written: try container.decode(String.self, forKey: .written),
                amount: try container.decode(Int.self, forKey: .amount)
            )
        case "category":
            self = .category(name: try container.decode(String.self, forKey: .name))
        case "account":
            self = .account(
                name: try container.decode(String.self, forKey: .name),
                reason: try container.decode(AccountReason.self, forKey: .reason)
            )
        case "currency":
            self = .currency(
                code: try container.decode(String.self, forKey: .currency),
                reason: try container.decode(CurrencyReason.self, forKey: .reason)
            )
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .kind, in: container, debugDescription: "Unknown kind \(kind)"
            )
        }
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .thousands(written, amount):
            try container.encode("thousands", forKey: .kind)
            try container.encode(written, forKey: .written)
            try container.encode(amount, forKey: .amount)
        case let .category(name):
            try container.encode("category", forKey: .kind)
            try container.encode(name, forKey: .name)
        case let .account(name, reason):
            try container.encode("account", forKey: .kind)
            try container.encode(name, forKey: .name)
            try container.encode(reason, forKey: .reason)
        case let .currency(code, reason):
            try container.encode("currency", forKey: .kind)
            try container.encode(code, forKey: .currency)
            try container.encode(reason, forKey: .reason)
        }
    }
}

/// Named by the phrase without an amount, so not written (FT-123): «такси» in «кофе 25к, такси».
struct CapturedWithoutAmount: Codable, Equatable, Sendable {
    /// As the phrase names it: «такси».
    let description: String
    /// The category the parser chose, by name; empty when it gave none.
    let category: String
}

extension CapturedWithoutAmount {
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        description = try container.decode(String.self, forKey: .description)
        category = try container.decodeIfPresent(String.self, forKey: .category) ?? ""
    }
}

/// A record the phrase names that the server refused to write (#299): «машина» in «кофе 25к, машина 1.2 млрд».
struct CapturedNotWritten: Codable, Equatable, Sendable {
    /// As the phrase names it: «машина».
    let description: String
    /// The server's own string — `amount_too_large`, `amount_invalid`, `no_account`, `refused`; one this build does not
    /// know is said as a refusal (`NotWrittenText`).
    let reason: String
    /// With `no_account`: the currency no visible account has.
    var currency: String? = nil
}

extension KeyedDecodingContainer {
    /// A list the answer may lack or carry in a form this build does not know: then none, and an element it cannot
    /// read is left out. What was written is extra to the ack: it never turns a written record back into a waiting
    /// one.
    func lenientList<Element: Decodable>(_ type: Element.Type, forKey key: Key) -> [Element] {
        (try? decodeIfPresent(LossyList<Element>.self, forKey: key))?.elements ?? []
    }
}
