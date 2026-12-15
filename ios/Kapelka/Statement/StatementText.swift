import Foundation

/// The words and numbers of the statement's screens (boards «Сверка по выписке», `design/index.md`): days «21 ноя»,
/// spans «18 ноя – 2 дек», counts «81 операция», sums without the unit as in the rows of the boards.
enum StatementText {
    private static let months = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"]

    /// `2026-11-21…` → «21 ноя»; a text that is not a day stays as it is.
    static func day(_ text: String) -> String {
        let parts = text.prefix(10).split(separator: "-")
        guard parts.count == 3, let month = Int(parts[1]), let day = Int(parts[2]), (1...12).contains(month) else {
            return String(text.prefix(10))
        }
        return "\(day) \(months[month - 1])"
    }

    /// `2026-11-24T18:12:00+05:00` → «24 ноя, 18:12»: the bank's moment in Tashkent, as the parse gives it.
    static func moment(_ occurredAt: String) -> String {
        let characters = Array(occurredAt)
        guard characters.count >= 16, characters[10] == "T" else { return day(occurredAt) }
        return "\(day(occurredAt)), \(String(characters[11..<16]))"
    }

    /// «18 ноя – 2 дек»; one day — «18 ноя»; none — empty.
    static func span(from: String?, to: String?) -> String {
        switch (from, to) {
        case let (from?, to?) where from.prefix(10) != to.prefix(10): "\(day(from)) – \(day(to))"
        case let (from?, _): day(from)
        case let (nil, to?): day(to)
        case (nil, nil): ""
        }
    }

    static func operations(_ count: Int) -> String {
        "\(count) \(RussianPlural.form(count, one: "операция", few: "операции", many: "операций"))"
    }

    /// «Проверить 81 операцию», «Записать 11 операций»: the accusative.
    static func operationsToDo(_ count: Int) -> String {
        "\(count) \(RussianPlural.form(count, one: "операцию", few: "операции", many: "операций"))"
    }

    /// «1 вопрос без ответа — в банке операция уже есть: ответьте и сверьте потом» (#976).
    static func unanswered(_ count: Int) -> String {
        let questions = "\(count) \(RussianPlural.form(count, one: "вопрос", few: "вопроса", many: "вопросов"))"
        let what = count == 1 ? "операция уже есть" : "эти операции уже есть"
        return "\(questions) без ответа — в банке \(what). Сверка сейчас учтёт \(count == 1 ? "её" : "их") дважды: ответьте и сверьте потом"
    }

    /// «Корректировка 5 дек −12 500 сум сделана после записанных сейчас операций — они могли учесться дважды» (#976).
    static func earlierAdjustment(day date: String, amount: String) -> String {
        "Корректировка \(day(date)) \(amount) сделана после записанных сейчас операций — они могли учесться дважды"
    }

    static func rows(_ count: Int) -> String {
        "\(count) \(RussianPlural.form(count, one: "строка", few: "строки", many: "строк"))"
    }

    static func moves(_ count: Int) -> String {
        "\(count) \(RussianPlural.form(count, one: "перемещение", few: "перемещения", many: "перемещений"))"
    }

    static func cards(_ count: Int) -> String {
        "\(count) \(RussianPlural.form(count, one: "карта", few: "карты", many: "карт"))"
    }

    /// A sum without the unit, as the rows of the boards: «−186 400», «+1 200 000», «500 000».
    static func amount(_ minor: Int, sign: MoneyText.Sign = .always) -> String {
        let text = MoneyText.format(minor: minor, currency: "UZS", sign: sign)
        return String(text.dropLast(MoneyText.nonBreakingSpace.count + MoneyText.unit("UZS").count))
    }

    /// «−540 000 и +1 200 000 сум» of a group's sums; nothing when both are zero.
    static func sums(debit: Int, credit: Int) -> String? {
        let parts = [debit > 0 ? amount(-debit) : nil, credit > 0 ? amount(credit) : nil].compactMap { $0 }
        guard !parts.isEmpty else { return nil }
        return parts.joined(separator: " и ") + "\(MoneyText.nonBreakingSpace)сум"
    }

    /// «Выписка ТВС», «Payme» — what the file is; a newer source as the server names it.
    static func source(_ source: String) -> String {
        switch source {
        case "tbc": "Выписка TBC"
        case "payme": "Payme"
        case "receipt": "Чек банка"
        default: source
        }
    }

    /// «TBC», «Payme» — the short name under a card.
    static func sourceShort(_ source: String) -> String {
        switch source {
        case "tbc": "TBC"
        case "payme": "Payme"
        case "receipt": "чек"
        default: source
        }
    }

    /// «Записаны раньше: Apple Pay, бот, вручную» — where the records found came from (`RecordSource`).
    static func recordSource(_ source: String) -> String {
        switch source {
        case "apple_pay": "Apple Pay"
        case "telegram": "бот"
        case "miniapp", "manual": "вручную"
        case "ios_shortcut": "iPhone"
        case "receipt": "чек"
        case "statement": "выписка"
        default: source
        }
    }

    /// The row's name when the file gives no shop or other side.
    static func title(of operation: StatementOperation) -> String {
        let merchant = operation.merchant.trimmingCharacters(in: .whitespacesAndNewlines)
        if !merchant.isEmpty { return merchant }
        switch operation.kind {
        case "purchase": return operation.isCredit ? "Возврат" : "Покупка"
        case "own_transfer": return "Перевод между картами"
        case "deposit_transfer": return operation.isCredit ? "Перевод с депозита" : "Перевод на депозит"
        case "card_transfer": return operation.isCredit ? "Перевод с карты" : "Перевод на карту"
        case "cash_withdrawal": return "Снятие наличных"
        case "cashback": return "Кэшбэк"
        case "interest": return "Проценты на остаток"
        default: return operation.isCredit ? "Поступление" : "Списание"
        }
    }

    /// The signed sum of a row: a debit «−», a credit «+».
    static func signed(_ operation: StatementOperation) -> String {
        amount(operation.isCredit ? operation.amountMinor : -operation.amountMinor)
    }

    /// What a question asks, under the row of «Нужен ответ».
    static func question(_ reason: String, credit: Bool) -> String {
        switch reason {
        case "card_transfer", "unknown_kind": credit ? "Доход или перемещение?" : "Трата или перемещение?"
        case "no_category": "Какая категория?"
        case "no_account": "Какой счёт?"
        case "currency": "Счёт карты не в сумах — какой счёт?"
        case "no_counterpart": credit ? "С какого счёта?" : "На какой счёт?"
        case "maybe_bank_copy": "Своя покупка или повтор выписки TBC?"
        default: "Что это?"
        }
    }

    /// Why a row of «Пропущено» is left out.
    static func skipped(_ skip: StatementReview.Skip) -> String {
        switch skip.reason {
        case "pending": "ещё не проведена банком"
        case "not_completed": skip.operation.statusLabel.isEmpty ? "не прошла" : skip.operation.statusLabel.lowercased()
        case "bank_statement_copy": "повтор строки выписки TBC"
        case "duplicate": "этот файл загружен дважды"
        case "foreign_amount": "сумма в валюте, не в сумах — запишите вручную"
        default: "не войдёт в запись"
        }
    }

    /// How a row of «Уже есть» was found.
    static func found(_ already: StatementReview.Already) -> String {
        if already.isDeletedSince { return "записано раньше, удалено" }
        if already.matchKind == "move" { return "перемещение" }
        if already.matchedBy == "external_id" { return "записано из выписки" }
        return already.source.map(recordSource) ?? "запись"
    }

    /// Under a move of «Переводы между счетами».
    static func transferReason(_ transfer: StatementReview.Transfer) -> String {
        switch transfer.reason {
        case "pair": "пара по сумме"
        case "cash_withdrawal": "снятие наличных"
        case "deposit": transfer.operations.first?.isCredit == true ? "с депозита" : "на депозит"
        default: "перемещение"
        }
    }

    /// The first letter of a category for its circle.
    static func letter(_ name: String) -> String {
        name.first.map { String($0).uppercased() } ?? "?"
    }
}
