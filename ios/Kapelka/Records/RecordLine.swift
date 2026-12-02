import Foundation

/// A record as one row of Pastel shows it (#499; `docs/pastel/components/TransactionList.md`, boards «История» and
/// «Главная»): the category's circle with its first letter, the category's name, the caption under it and the amount.
/// One row for «Записи» and «Последние операции» of Home (`RecordLineView`).
struct RecordLine: Equatable, Sendable {
    /// The category's name; «Доход» or «Расход» for a record without one.
    let name: String
    /// The note under the name: on Home the note alone, in the history «заметка · счёт».
    let caption: String
    /// The first letter of the name, in the circle.
    let letter: String
    /// A Pastel colour of the category: `mint`, `peach`…; `mist` for an unknown one.
    let color: String
    /// «−186 400», «+300,00 USD»: сумы without the unit, as the boards — another currency with it.
    let amount: String
    /// What VoiceOver says of the amount: always with the unit — «−186 400 сум».
    let spokenAmount: String
    let isIncome: Bool
    /// «Проверить»: the server was unsure of the category.
    let needsReview: Bool

    init(
        name: String, caption: String, color: String?, amount: String, spokenAmount: String, isIncome: Bool,
        needsReview: Bool
    ) {
        self.name = name
        self.caption = caption
        letter = String(name.prefix(1)).uppercased()
        self.color = color ?? "mist"
        self.amount = amount
        self.spokenAmount = spokenAmount
        self.isIncome = isIncome
        self.needsReview = needsReview
    }

    /// What VoiceOver reads for the whole row: «Кафе, проверить, кофе · Карта, −25 000 сум».
    var spoken: String {
        [name, needsReview ? "проверить" : "", caption, spokenAmount]
            .filter { !$0.isEmpty }
            .joined(separator: ", ")
    }

    /// A record's amount the boards' way: сумы without «сум», another currency with its code.
    static func amount(minor: Int, currency: String) -> String {
        let text = MoneyText.format(minor: minor, currency: currency, sign: .always)
        let sum = MoneyText.nonBreakingSpace + MoneyText.unit("UZS")
        return currency == "UZS" && text.hasSuffix(sum) ? String(text.dropLast(sum.count)) : text
    }

    /// The name of a record without a category.
    static func name(category: String?, type: Record.Kind) -> String {
        guard let category, !category.isEmpty else { return type == .income ? "Доход" : "Расход" }
        return category
    }
}

extension RecordLine {
    /// A record of the history: «заметка · счёт» under the category.
    init(record: Record, accountName: String?) {
        let note = [record.description, record.merchant ?? ""]
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty }
        let signed = record.type == .income ? record.amountMinor : -record.amountMinor
        self.init(
            name: Self.name(category: record.category, type: record.type),
            caption: [note, accountName].compactMap { $0 }.joined(separator: " · "),
            color: record.categoryColor,
            amount: Self.amount(minor: signed, currency: record.currency),
            spokenAmount: MoneyText.signed(record),
            isIncome: record.type == .income,
            needsReview: record.needsReview
        )
    }
}
