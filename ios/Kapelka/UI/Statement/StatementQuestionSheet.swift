import SwiftUI

/// The bottom sheet of a row (boards «Выписка · вопрос по переводу» and «… по поступлению»): the sum and the card, «Что
/// это» with «Не записывать» last (#643), then the categories or the accounts; «Готово» once the answer is whole, and
/// «Снять ответ» under it when one was given.
struct StatementQuestionSheet: View {
    let question: StatementQuestion
    let book: StatementBook
    let done: (StatementAnswer) -> Void
    /// «Снять ответ»: the answer given before is taken back.
    let clear: () -> Void
    let close: () -> Void

    @State private var choice: StatementQuestion.Choice
    /// The guessed category tapped: its tile is no longer dashed.
    @State private var guessConfirmed = false
    @Environment(\.dynamicTypeSize) private var typeSize

    init(question: StatementQuestion, book: StatementBook, done: @escaping (StatementAnswer) -> Void,
         clear: @escaping () -> Void = {}, close: @escaping () -> Void) {
        self.question = question
        self.book = book
        self.done = done
        self.clear = clear
        self.close = close
        _choice = State(initialValue: question.start)
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    heading
                    if question.options.count > 1 {
                        StatementLabel(text: "Что это")
                        options
                    }
                    if question.asksAccount, choice.option == .record {
                        StatementLabel(text: "Счёт")
                        accounts(selected: choice.ownAccountId, except: nil) { choice.ownAccountId = $0 }
                    }
                    switch choice.option {
                    case .record?:
                        StatementLabel(text: question.type == .income ? "Категория дохода" : "Категория расхода")
                        categories
                    case .move?:
                        StatementLabel(text: question.operation.isCredit ? "С какого счёта" : "На какой счёт")
                        accounts(selected: choice.otherAccountId, except: question.accountId) { choice.otherAccountId = $0 }
                    case .skip?, nil:
                        EmptyView()
                    }
                }
                .padding(16)
            }
            Button("Готово") {
                if let answer = question.answer(choice) { done(answer) }
            }
            .buttonStyle(.pastelPrimary)
            .disabled(question.answer(choice) == nil)
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
            if question.canClear {
                Button("Снять ответ", action: clear)
                    .buttonStyle(.pastelSecondary)
                    .padding(.bottom, 8)
            }
        }
        .background(PastelColor.background.color.ignoresSafeArea())
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top) {
                Text(StatementText.title(of: question.operation))
                    .font(.title3.weight(.heavy))
                    .foregroundStyle(PastelColor.ink.color)
                Spacer(minLength: 8)
                Button(action: close) {
                    Image(systemName: "xmark")
                        .font(.body.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                        .frame(width: 44, height: 44)
                        .background(PastelColor.card.color, in: Circle())
                }
                .accessibilityLabel("Закрыть")
            }
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) { amount; Spacer(minLength: 8); place }
                VStack(alignment: .leading, spacing: 4) { amount; place }
            }
        }
    }

    private var amount: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(StatementText.signed(question.operation))
                .font(.largeTitle.weight(.heavy).monospacedDigit())
                .foregroundStyle((question.operation.isCredit ? PastelColor.income : .ink).color)
            Text("сум")
                .font(.subheadline.weight(.bold))
                .foregroundStyle(PastelColor.muted.color)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.6)
    }

    private var place: some View {
        Text("\(book.name(of: question.accountId)) · \(StatementText.moment(question.operation.occurredAt))")
            .font(.footnote.weight(.medium))
            .foregroundStyle(PastelColor.muted.color)
    }

    private var options: some View {
        StatementCard {
            ForEach(Array(question.options.enumerated()), id: \.offset) { index, option in
                if index > 0 { StatementDivider() }
                let (title, caption) = question.title(of: option)
                radioRow(title: title, caption: caption, selected: choice.option == option) {
                    choice.option = option
                }
            }
        }
    }

    private func accounts(selected: String?, except: String?, pick: @escaping (String) -> Void) -> some View {
        let accounts = book.usable.filter { $0.id != except }
        return StatementCard {
            if accounts.isEmpty {
                Text("Других счетов в сумах нет — добавьте счёт в Mini App")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
                    .padding(.vertical, 16)
            }
            ForEach(Array(accounts.enumerated()), id: \.element.id) { index, balance in
                if index > 0 { StatementDivider() }
                radioRow(
                    title: balance.account.name,
                    caption: MoneyText.format(minor: balance.balanceMinor, currency: balance.account.currency),
                    selected: selected == balance.id
                ) {
                    pick(balance.id)
                }
            }
        }
    }

    private func radioRow(title: String, caption: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.body.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                    Text(caption)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(PastelColor.muted.color)
                }
                Spacer(minLength: 8)
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.title2)
                    .foregroundStyle((selected ? PastelColor.ink : .muted).color)
            }
            .padding(.vertical, 12)
            .frame(minHeight: 60)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var categories: some View {
        let categories = book.categories(of: question.type)
        return LazyVGrid(columns: [GridItem(.adaptive(minimum: typeSize.isAccessibilitySize ? 150 : 80), spacing: 8)], spacing: 8) {
            ForEach(categories) { category in
                let selected = choice.categoryId == category.id
                let guessed = selected && category.id == question.guess && !guessConfirmed
                Button {
                    // A tap on the guessed tile confirms it, as in the category picker
                    if category.id == question.guess { guessConfirmed = true }
                    choice.categoryId = category.id
                } label: {
                    Text(category.name)
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(PastelColor.pastelInk.color)
                        .lineLimit(2)
                        .minimumScaleFactor(0.7)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 6)
                        .frame(maxWidth: .infinity, minHeight: 56)
                        .background(PastelColor.pastel(category.color).color,
                                    in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .overlay {
                            if guessed {
                                // A guess: dashed 2 pt `ink`, 2 pt off the tile (`Picker.md`)
                                RoundedRectangle(cornerRadius: 18, style: .continuous)
                                    .strokeBorder(PastelColor.ink.color, style: StrokeStyle(lineWidth: 2, dash: [5, 4]))
                                    .padding(-2)
                            } else if selected {
                                RoundedRectangle(cornerRadius: 16, style: .continuous)
                                    .strokeBorder(PastelColor.ink.color, lineWidth: 2)
                            }
                        }
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityValue(guessed ? "Предположение" : "")
            }
        }
    }
}
