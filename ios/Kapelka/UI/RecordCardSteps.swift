import SwiftUI

/// A screen pushed inside the record card (#653): the amount, the category, the account, the date or the note. Each
/// changes the draft and goes back; «Готово» of the card saves.
struct RecordCardStepView: View {
    let card: RecordCard
    let step: RecordCard.Step
    @Binding var path: [RecordCard.Step]

    var body: some View {
        switch step {
        case .amount: RecordAmountStep(card: card, back: back)
        case .category: RecordCategoryStep(card: card, back: back)
        case .account: RecordAccountStep(card: card, back: back)
        case .date: RecordDateStep(card: card, back: back)
        case .note: RecordNoteStep(card: card, back: back)
        case .split: RecordSplitStep(card: card)
        }
    }

    private func back() {
        if !path.isEmpty {
            path.removeLast()
        }
    }
}

/// «Сумма» (board «Карточка · правка суммы»): the system's decimal keypad under a large amount — the current one pale
/// until the first digit replaces it, as on the Mini App's keypad; «≈ 11,46 USD» under it; «Готово» names what is
/// missing or over the limit.
private struct RecordAmountStep: View {
    let card: RecordCard
    let back: () -> Void

    @State private var typed = ""
    @FocusState private var focused: Bool
    /// The amount grows with «Размер текста» (#833): a fixed 48 stayed small with large type
    @ScaledMetric(relativeTo: .largeTitle) private var amountSize: CGFloat = 48

    private var minor: Int? { AmountEntry.minor(typed, currency: card.draft.currency) }
    /// Nothing typed keeps the amount: «Готово» goes back as it is.
    private var save: (label: String, ready: Bool) {
        typed.isEmpty ? ("Готово", true) : AmountEntry.save(minor)
    }

    var body: some View {
        VStack(spacing: 12) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(card.draft.type == .expense ? MoneyText.minus : "+")
                    .foregroundStyle(typed.isEmpty ? PastelColor.muted.color : PastelColor.ink.color)
                TextField(
                    "",
                    text: Binding(get: { typed }, set: { typed = AmountEntry.formatted($0, currency: card.draft.currency) }),
                    prompt: Text(AmountEntry.text(of: card.draft.amountMinor, currency: card.draft.currency))
                        .foregroundStyle(PastelColor.muted.color)
                )
                .keyboardType(card.draft.currency == "UZS" ? .numberPad : .decimalPad)
                .focused($focused)
                .fixedSize()
                .foregroundStyle(PastelColor.ink.color)
                Text(card.unit)
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(PastelColor.muted.color)
            }
            .font(.system(size: amountSize, weight: .heavy).monospacedDigit())
            .lineLimit(1)
            .minimumScaleFactor(0.5)
            .padding(.top, 32)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Сумма")
            .accessibilityValue(typed.isEmpty ? "\(card.amountText) \(card.unit)" : "\(typed) \(card.unit)")
            if let conversion = card.conversion(of: minor ?? card.draft.amountMinor) {
                Text(conversion)
                    .font(.footnote.weight(.semibold).monospacedDigit())
                    .foregroundStyle(PastelColor.ink.color)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(PastelColor.track.color, in: Capsule())
            }
            if !save.ready {
                Text(save.label)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.red)
            }
            Spacer()
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 16)
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle("Сумма")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Готово") {
                    if let minor {
                        card.setAmount(minor)
                    }
                    back()
                }
                .fontWeight(.bold)
                .disabled(!save.ready)
            }
        }
        .onAppear { focused = true }
        // «Назад» keeps what was typed in the draft, as «Готово» does; an amount over the limit is not taken
        .onDisappear {
            if let minor {
                card.setAmount(minor)
            }
        }
    }
}

/// «Категория расхода» / «Категория дохода» (board «Карточка · выбор категории»): the visible categories of the type with
/// their colour, each subcategory under its parent (#711), the chosen one checked. A tap chooses and goes back.
/// «Новая категория» on top pushes the form; what it adds — a subcategory too — is chosen.
private struct RecordCategoryStep: View {
    let card: RecordCard
    let back: () -> Void

    @Environment(\.addCategory) private var addCategory
    @State private var adding = false

    var body: some View {
        List {
            if addCategory != nil {
                Button {
                    adding = true
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "plus")
                            .font(.footnote.weight(.heavy))
                            .foregroundStyle(PastelColor.ink.color)
                            .frame(width: 28, height: 28)
                            .background(PastelColor.track.color, in: Circle())
                            .accessibilityHidden(true)
                        Text("Новая категория")
                            .fontWeight(.semibold)
                            .foregroundStyle(PastelColor.ink.color)
                    }
                }
            }
            let names = card.categories.map(\.name)
            ForEach(CategoryTree.rows(card.categories)) { row in
                let category = row.category
                let chosen = category.id == card.draft.categoryId
                Button {
                    choose(category.id)
                } label: {
                    HStack(spacing: 12) {
                        Circle()
                            .fill(PastelColor.pastel(category.color).color)
                            .frame(width: row.isChild ? 22 : 28, height: row.isChild ? 22 : 28)
                            .overlay {
                                Text(CategoryMonogram.letters(category.name, among: names))
                                    .font(.caption.weight(.heavy))
                                    .minimumScaleFactor(0.6)
                                    .lineLimit(1)
                                    .padding(2)
                                    .foregroundStyle(PastelColor.pastelInk.color)
                            }
                            .padding(.leading, row.isChild ? 24 : 0)
                            .accessibilityHidden(true)
                        Text(category.name)
                            .foregroundStyle(PastelColor.ink.color)
                        if category.isHidden {
                            Text("скрыта")
                                .font(.footnote)
                                .foregroundStyle(PastelColor.muted.color)
                        }
                        Spacer()
                        if chosen {
                            Image(systemName: "checkmark")
                                .fontWeight(.semibold)
                                .foregroundStyle(PastelColor.ink.color)
                                .accessibilityHidden(true)
                        }
                    }
                }
                .accessibilityLabel(row.parentName.map { "\($0), \(category.name)" } ?? category.name)
                .accessibilityAddTraits(chosen ? .isSelected : [])
            }
        }
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle(card.draft.type == .expense ? "Категория расхода" : "Категория дохода")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(isPresented: $adding) {
            if let addCategory {
                ScrollView {
                    NewCategoryForm(
                        type: card.draft.type,
                        categories: card.allCategories,
                        parentId: card.category.flatMap { $0.parentId ?? ($0.isOther ? nil : $0.id) },
                        add: addCategory
                    ) { category in
                        card.took(category)
                        adding = false
                        choose(category.id)
                    }
                    .padding(16)
                }
                .background(PastelColor.background.color.ignoresSafeArea())
                .navigationTitle("Новая категория")
                .navigationBarTitleDisplayMode(.inline)
            }
        }
    }

    private func choose(_ categoryId: String) {
        if card.savesCategoryAtOnce {
            // Not tied to the screen: the card closes itself once the copy took it
            Task { await card.chooseCategoryAndSave(categoryId) }
        } else {
            card.chooseCategory(categoryId)
            back()
        }
    }
}

/// «Счёт»: the visible accounts with their currency, the chosen one checked; another currency keeps the number and
/// offers «Пересчитать» on the card.
private struct RecordAccountStep: View {
    let card: RecordCard
    let back: () -> Void

    var body: some View {
        List {
            ForEach(card.accounts) { account in
                let chosen = account.id == card.draft.accountId
                Button {
                    card.chooseAccount(account.id)
                    back()
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(account.name)
                                .foregroundStyle(PastelColor.ink.color)
                            Text(MoneyText.unit(account.currency))
                                .font(.footnote)
                                .foregroundStyle(PastelColor.muted.color)
                        }
                        Spacer()
                        if chosen {
                            Image(systemName: "checkmark")
                                .fontWeight(.semibold)
                                .foregroundStyle(PastelColor.ink.color)
                                .accessibilityHidden(true)
                        }
                    }
                }
                .accessibilityAddTraits(chosen ? .isSelected : [])
            }
        }
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle("Счёт")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// «Дата» (board «Карточка · выбор даты»): «Сегодня» and «Вчера» in one tap, then the system's calendar up to today.
private struct RecordDateStep: View {
    let card: RecordCard
    let back: () -> Void

    var body: some View {
        List {
            Section {
                HStack(spacing: 8) {
                    quick("Сегодня", card.today)
                    quick("Вчера", card.yesterday)
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }
            Section {
                DatePicker(
                    "Дата",
                    selection: Binding(get: { card.dayDate }, set: { date in
                        card.setDate(date)
                        back()
                    }),
                    in: ...card.today,
                    displayedComponents: .date
                )
                .datePickerStyle(.graphical)
                .environment(\.locale, Locale(identifier: "ru_RU"))
                .tint(PastelColor.ink.color)
            }
        }
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle("Дата")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func quick(_ title: String, _ date: Date) -> some View {
        Button {
            card.setDate(date)
            back()
        } label: {
            Text(title)
                .font(.subheadline.weight(.bold))
                .padding(.horizontal, 16)
                .frame(minHeight: 44)
        }
        .buttonStyle(.plain)
        .foregroundStyle(PastelColor.ink.color)
        .background(PastelColor.card.color, in: Capsule())
    }
}

/// «Заметка»: the field at the top, so the keyboard covers nothing; «Готово» or Return keeps it.
private struct RecordNoteStep: View {
    let card: RecordCard
    let back: () -> Void

    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        List {
            TextField("Заметка", text: $text)
                .focused($focused)
                .submitLabel(.done)
                .onSubmit(done)
        }
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle("Заметка")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Готово", action: done)
                    .fontWeight(.bold)
            }
        }
        .onAppear {
            text = card.draft.note
            focused = true
        }
        // «Назад» keeps what was typed in the draft, as «Готово» does
        .onDisappear { card.setNote(text) }
    }

    private func done() {
        card.setNote(text)
        back()
    }
}

/// «Разделить на категории» (#720): parts with a category and an amount each; the record keeps the rest in its own
/// category. «Разделить» writes the parts as records of the record's day and account.
private struct RecordSplitStep: View {
    let card: RecordCard

    private struct Part: Identifiable {
        let id = UUID()
        var categoryId: String?
        var typed = ""
    }

    @State private var parts = [Part()]
    @State private var busy = false

    private var currency: String { card.draft.currency }
    private func minor(_ part: Part) -> Int? { AmountEntry.minor(part.typed, currency: currency) }
    private var taken: Int { parts.compactMap(minor).reduce(0, +) }
    private var rest: Int { card.record.amountMinor - taken }
    private var ready: Bool {
        !busy && rest > 0 && parts.allSatisfy { $0.categoryId != nil && (minor($0) ?? 0) > 0 }
    }

    var body: some View {
        List {
            Section {
                HStack {
                    Text("Останется в «\(card.category?.name ?? "Категория")»")
                        .foregroundStyle(PastelColor.ink.color)
                    Spacer()
                    Text(MoneyText.format(minor: max(rest, 0), currency: currency))
                        .font(.body.weight(.bold).monospacedDigit())
                        .foregroundStyle(rest > 0 ? PastelColor.ink.color : .red)
                }
            } footer: {
                Text("Из \(MoneyText.format(minor: card.record.amountMinor, currency: currency)). Каждая часть станет отдельной записью того же дня и счёта.")
            }
            ForEach($parts) { $part in
                Section {
                    Picker("Категория", selection: $part.categoryId) {
                        Text("Выберите").tag(String?.none)
                        ForEach(CategoryTree.rows(card.categories.filter { !$0.isHidden })) { row in
                            Text(row.parentName.map { "\($0) · \(row.category.name)" } ?? row.category.name)
                                .tag(Optional(row.id))
                        }
                    }
                    TextField("Сумма", text: Binding(
                        get: { part.typed },
                        set: { part.typed = AmountEntry.formatted($0, currency: currency) }
                    ))
                    .keyboardType(currency == "UZS" ? .numberPad : .decimalPad)
                    .font(.body.weight(.bold).monospacedDigit())
                }
            }
            .onDelete { parts.remove(atOffsets: $0) }
            Section {
                Button {
                    parts.append(Part())
                } label: {
                    Label("Ещё часть", systemImage: "plus")
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle("Разделить")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Разделить") {
                    let split = parts.compactMap { part -> SplitPart? in
                        guard let categoryId = part.categoryId, let amount = minor(part) else { return nil }
                        return SplitPart(categoryId: categoryId, amountMinor: amount)
                    }
                    busy = true
                    Task {
                        _ = await card.split(split)
                        busy = false
                    }
                }
                .fontWeight(.bold)
                .disabled(!ready)
            }
        }
    }
}
