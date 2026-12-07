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
    /// «Комментарий» (#712): given with «Готово», before the answer.
    let noted: (String) -> Void
    /// A category «Новая категория» added (#711): the review lists it before the copy has it.
    let added: (CopyCategory) -> Void

    @State private var choice: StatementQuestion.Choice
    /// The guessed category tapped: its tile is no longer dashed.
    @State private var guessConfirmed = false
    @State private var note: String
    @State private var adding = false
    /// Added here, until `book` has them.
    @State private var newCategories: [CopyCategory] = []
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.addCategory) private var addCategory

    init(question: StatementQuestion, book: StatementBook, note: String = "",
         done: @escaping (StatementAnswer) -> Void, clear: @escaping () -> Void = {}, close: @escaping () -> Void,
         noted: @escaping (String) -> Void = { _ in }, added: @escaping (CopyCategory) -> Void = { _ in }) {
        self.question = question
        self.book = book
        self.done = done
        self.clear = clear
        self.close = close
        self.noted = noted
        self.added = added
        _choice = State(initialValue: question.start)
        _note = State(initialValue: note)
    }

    /// The book's categories and the ones just added.
    private var allCategories: [CopyCategory] {
        book.categories + newCategories.filter { new in book.category(new.id) == nil }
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
                        if adding, let addCategory {
                            NewCategoryForm(type: question.type, categories: allCategories, add: addCategory) { category in
                                if book.category(category.id) == nil, !newCategories.contains(where: { $0.id == category.id }) {
                                    newCategories.append(category)
                                }
                                added(category)
                                choice.categoryId = category.id
                                adding = false
                            }
                        }
                    case .move?:
                        StatementLabel(text: question.operation.isCredit ? "С какого счёта" : "На какой счёт")
                        accounts(selected: choice.otherAccountId, except: question.accountId) { choice.otherAccountId = $0 }
                    case .skip?, nil:
                        EmptyView()
                    }
                    if choice.option == .record || choice.option == .move {
                        StatementLabel(text: "Комментарий")
                        TextField("С кем, зачем — для себя", text: $note, axis: .vertical)
                            .lineLimit(1...4)
                            .font(.body.weight(.medium))
                            .foregroundStyle(PastelColor.ink.color)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 14)
                            .frame(minHeight: 52)
                            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                            .accessibilityLabel("Комментарий")
                    }
                }
                .padding(16)
            }
            Button("Готово") {
                if let answer = question.answer(choice) {
                    noted(answer == .skip ? "" : note)
                    done(answer)
                }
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
        let visible = allCategories.filter { $0.type == question.type && !$0.isHidden }.sorted { $0.sortOrder < $1.sortOrder }
        return LazyVGrid(columns: [GridItem(.adaptive(minimum: typeSize.isAccessibilitySize ? 150 : 80), spacing: 8)], spacing: 8) {
            ForEach(CategoryTree.rows(visible)) { row in
                categoryTile(row)
            }
            if addCategory != nil {
                Button {
                    adding.toggle()
                } label: {
                    VStack(spacing: 2) {
                        Image(systemName: "plus").font(.footnote.weight(.heavy))
                        Text("Новая").font(.footnote.weight(.bold))
                    }
                    .foregroundStyle(PastelColor.ink.color)
                    .frame(maxWidth: .infinity, minHeight: 56)
                    .overlay {
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .strokeBorder(PastelColor.muted.color, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Новая категория")
            }
        }
    }

    private func categoryTile(_ row: CategoryTree.Row) -> some View {
        let category = row.category
        let selected = choice.categoryId == category.id
        let guessed = selected && category.id == question.guess && !guessConfirmed
        return Button {
            // A tap on the guessed tile confirms it, as in the category picker
            if category.id == question.guess { guessConfirmed = true }
            choice.categoryId = category.id
        } label: {
            VStack(spacing: 0) {
                if let parent = row.parentName {
                    Text(parent)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(PastelColor.pastelInk.color.opacity(0.7))
                        .lineLimit(1)
                }
                Text(category.name)
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(PastelColor.pastelInk.color)
                    .lineLimit(2)
            }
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
        .accessibilityLabel(row.parentName.map { "\($0), \(category.name)" } ?? category.name)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityValue(guessed ? "Предположение" : "")
    }
}
