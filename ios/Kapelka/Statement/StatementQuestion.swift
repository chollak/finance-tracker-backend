import Foundation

/// The sheet over a row of the review (boards «Выписка · вопрос по переводу» and «… по поступлению»): what the row is
/// and, by that, its category or the other account. A row of «Новые» opens it too, with the category alone. Every row
/// may be left out («Не записывать», #643): the other half of a transfer the review did not pair, a row written before.
/// An answer given may be taken back («Снять ответ»).
struct StatementQuestion: Identifiable, Equatable {
    enum Option: Equatable {
        /// A spending (a debit) or an income (a credit) with a category.
        case record
        /// A move between the card's account and another of the user's.
        case move
        /// Not written: a Payme row repeating the bank's statement, or a row the user knows is written otherwise.
        case skip
    }

    /// What the sheet starts with: the answer given before, or the server's hint.
    struct Choice: Equatable {
        var option: Option?
        var categoryId: String?
        /// The other account of a move.
        var otherAccountId: String?
        /// The account of a record whose card has none (`no_account`) or is in another currency (`currency`).
        var ownAccountId: String?
    }

    let operation: StatementOperation
    /// The card's account; `nil` when the card has none.
    let accountId: String?
    /// The question's reason; `nil` for a row of «Новые».
    let reason: String?
    let options: [Option]
    /// The record's own account is chosen here: the card has none, or it is not in сум.
    let asksAccount: Bool
    let start: Choice
    /// An answer was given (or another category chosen): «Снять ответ» takes it back.
    let canClear: Bool
    /// The category the sheet starts with as a guess — the server's hint of a question not answered, or a new row's
    /// category the server is not sure of: its tile is dashed until tapped (`docs/pastel/components/Picker.md`, #639).
    var guess: String? = nil

    var id: String { operation.externalId }

    var type: Record.Kind { operation.isCredit ? .income : .expense }

    /// A row of «Нужен ответ».
    static func ask(_ item: StatementReview.Ask, answer: StatementAnswer?) -> StatementQuestion {
        let asksAccount = item.accountId == nil || item.reason == "no_account" || item.reason == "currency"
        let kinds: [Option] = switch item.reason {
        case "no_category", "no_account", "currency", "maybe_bank_copy": [.record]
        default: asksAccount ? [.record] : [.record, .move]
        }
        let options = kinds + [.skip]
        var start = Choice(categoryId: item.category?.id)
        switch answer {
        case let .record(_, categoryId, accountId)?:
            start = Choice(option: .record, categoryId: categoryId, ownAccountId: asksAccount ? accountId : nil)
        case let .move(other)?:
            start = Choice(option: .move, otherAccountId: other)
        case .skip?:
            start = Choice(option: .skip)
        case nil:
            if kinds.count == 1 || item.category != nil {
                start.option = .record
            } else if item.reason == "no_counterpart" {
                start.option = .move
            }
        }
        return StatementQuestion(
            operation: item.operation, accountId: item.accountId, reason: item.reason, options: options,
            asksAccount: asksAccount, start: start, canClear: answer != nil, guess: answer == nil ? item.category?.id : nil
        )
    }

    /// A row of «Новые»: another category than the one guessed (`categoryId`, `nil` — the guess), or not written.
    static func new(_ item: StatementReview.New, categoryId: String?, skipped: Bool) -> StatementQuestion {
        StatementQuestion(
            operation: item.operation, accountId: item.accountId, reason: nil, options: [.record, .skip], asksAccount: false,
            start: Choice(option: skipped ? .skip : .record, categoryId: categoryId ?? item.category.id),
            canClear: skipped || categoryId != nil,
            guess: categoryId == nil && !item.category.sure ? item.category.id : nil
        )
    }

    /// The answer the choice makes; `nil` until it is whole.
    func answer(_ choice: Choice) -> StatementAnswer? {
        switch choice.option {
        case .record?:
            guard let categoryId = choice.categoryId, let account = asksAccount ? choice.ownAccountId : accountId else {
                return nil
            }
            return .record(type: type, categoryId: categoryId, accountId: account)
        case .move?:
            guard let other = choice.otherAccountId, other != accountId else { return nil }
            return .move(otherAccountId: other)
        case .skip?:
            return .skip
        case nil:
            return nil
        }
    }

    /// «Трата» / «Доход», and what it means.
    func title(of option: Option) -> (String, String) {
        let credit = operation.isCredit
        switch option {
        case .record:
            return credit ? ("Доход", "Войдёт в доходы месяца") : ("Трата", "Войдёт в расходы месяца")
        case .move:
            return credit
                ? ("Перемещение со своего счёта", "Не доход: деньги уже были ваши")
                : ("Перемещение на свой счёт", "Не трата: деньги остались у вас")
        case .skip where reason == "maybe_bank_copy":
            return ("Повтор выписки TBC", "Не запишу: эта операция уже есть в выписке банка")
        case .skip:
            return ("Не записывать", "Эта операция уже учтена — например, вторая половина перевода")
        }
    }
}
