import SwiftUI

/// The record card (#653) as a system sheet: a grouped `List` on Pastel's grey with its own `NavigationStack`, so the
/// amount, the category, the account, the date and the note open inside the card — never a sheet over the sheet.
/// «Отмена» on the left, «Готово» on the right; with changes not saved a swipe down asks «Отменить правки?» (#664).
/// Half a screen can be dragged to; it opens whole — the fields and «Удалить операцию» need it — and a choice always
/// takes the whole.
struct RecordCardSheet: View {
    let card: RecordCard

    @State private var path: [RecordCard.Step] = []
    @State private var detent: PresentationDetent = .large
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        NavigationStack(path: $path) {
            RecordCardForm(card: card, path: $path)
                .navigationDestination(for: RecordCard.Step.self) { step in
                    RecordCardStepView(card: card, step: step, path: $path)
                }
        }
        .presentationDetents(RecordCardLayout.detents(at: typeSize), selection: $detent)
        .presentationDragIndicator(.visible)
        .confirmsDiscardingChanges(card.isChanged, discard: card.close)
        .sensoryFeedback(.selection, trigger: card.choices)
        .onAppear {
            if let step = card.firstStep, path.isEmpty {
                path = [step]
            }
        }
        .onChange(of: path) {
            // A choice needs the whole screen; back from the category of a new type without one, the type comes back
            if !path.isEmpty {
                detent = .large
            }
            if !path.contains(.category) {
                card.cancelTypeChange()
            }
        }
        .task { await card.load() }
    }
}

/// How tall the card opens.
enum RecordCardLayout {
    static func detents(at size: DynamicTypeSize) -> Set<PresentationDetent> {
        size.isAccessibilitySize ? [.large] : [.medium, .large]
    }
}

/// The card itself (board «Карточка операции»): «Расход / Доход», the amount, the fields, «Удалить операцию».
private struct RecordCardForm: View {
    let card: RecordCard
    @Binding var path: [RecordCard.Step]

    var body: some View {
        List {
            Section {
                Picker("Тип", selection: Binding(get: { card.draft.type }, set: { kind in
                    card.chooseType(kind)
                    // The category of the new type is chosen next (`TxnSheet.md`)
                    if card.draft.categoryId == nil {
                        path.append(.category)
                    }
                })) {
                    Text("Расход").tag(Record.Kind.expense)
                    Text("Доход").tag(Record.Kind.income)
                }
                .pickerStyle(.segmented)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }
            if card.draft.needsReview {
                RecordCardReview(card: card)
            }
            Section {
                NavigationLink(value: RecordCard.Step.amount) {
                    RecordCardAmount(card: card)
                }
                .accessibilityLabel("Сумма: \(card.amountText) \(card.unit)")
                .accessibilityHint("Изменить")
            }
            if let recalculation = card.recalculation {
                Section {
                    Text(Recalculation.note)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(PastelColor.muted.color)
                    let label = recalculation.label(currency: card.draft.currency)
                    Button(label.text, action: card.applyRecalculation)
                        .disabled(!label.ready)
                }
            }
            Section {
                field(.category, "Категория", card.category?.name, empty: "Выберите", color: card.category?.color)
                if !card.accounts.isEmpty {
                    field(.account, "Счёт", card.account?.name, empty: "Выберите")
                }
                field(.date, "Дата", card.dateTitle, empty: "")
                field(.note, "Заметка", card.draft.note.isEmpty ? nil : card.draft.note, empty: "Добавить")
            } footer: {
                if let problem = card.problem {
                    Text(problem)
                        .foregroundStyle(.red)
                }
            }
            if let merchant = card.ruleMerchant, let category = card.category {
                RecordCardRule(card: card, merchant: merchant, category: category.name)
            }
            if card.canRepeat {
                Section {
                    // The saved record is repeated, not the changes on the card: with them it waits for «Готово»
                    Button {
                        Task { await card.repeatToday() }
                    } label: {
                        // Left, as «Разделить» under it (UX audit 2026-12-06)
                        Label("Повторить сегодня", systemImage: "plus.square.on.square")
                    }
                    .disabled(!card.repeatsNow)
                    // Several categories in one payment (#720): «Продукты» and «Дом» of one receipt
                    NavigationLink(value: RecordCard.Step.split) {
                        Label("Разделить на категории", systemImage: "square.split.2x1")
                    }
                    .disabled(!card.repeatsNow)
                } footer: {
                    // Grey without a word read as broken (UX audit 2026-12-06)
                    if !card.repeatsNow {
                        Text("Сначала сохраните правки — «Готово».")
                    }
                }
            }
            Section {
                Button(role: .destructive) {
                    Task { await card.delete() }
                } label: {
                    Label("Удалить операцию", systemImage: "trash")
                        .foregroundStyle(.red)
                        .frame(maxWidth: .infinity)
                }
                .tint(.red)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        // «Расход / Доход» is the switch right under it: the title names the record, not its type (UX audit 2026-12-06)
        .navigationTitle(card.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Отмена", action: card.close)
            }
            ToolbarItem(placement: .confirmationAction) {
                if card.isSaving {
                    ProgressView()
                } else {
                    Button("Готово") {
                        Task { await card.save() }
                    }
                    .fontWeight(.bold)
                    .disabled(!card.canSave)
                }
            }
        }
        .accessibilityLabel(card.spoken)
    }

    /// A row of the fields (`TxnSheet.md`): the label muted on the left, the value bold on the right, a chevron; an empty
    /// value muted. With large type the value goes under the label.
    private func field(
        _ step: RecordCard.Step, _ label: String, _ value: String?, empty: String, color: String? = nil
    ) -> some View {
        NavigationLink(value: step) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) {
                    fieldLabel(label)
                    Spacer(minLength: 8)
                    fieldValue(value, empty: empty, color: color)
                }
                VStack(alignment: .leading, spacing: 4) {
                    fieldLabel(label)
                    fieldValue(value, empty: empty, color: color)
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(label): \(value ?? empty)")
        .accessibilityHint("Изменить")
    }

    private func fieldLabel(_ label: String) -> some View {
        Text(label)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(PastelColor.muted.color)
    }

    private func fieldValue(_ value: String?, empty: String, color: String?) -> some View {
        HStack(spacing: 8) {
            if let color, value != nil {
                Circle()
                    .fill(PastelColor.pastel(color).color)
                    .frame(width: 12, height: 12)
            }
            Text(value ?? empty)
                .font(.subheadline.weight(value == nil ? .medium : .bold))
                .foregroundStyle((value == nil ? PastelColor.muted : PastelColor.ink).color)
                .lineLimit(2)
        }
    }
}

/// The amount as the board draws it: large and heavy, the unit muted after it, a pencil in a circle.
private struct RecordCardAmount: View {
    let card: RecordCard

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(card.amountText)
                    .font(.largeTitle.weight(.heavy).monospacedDigit())
                    .foregroundStyle((card.draft.type == .income ? PastelColor.income : PastelColor.ink).color)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                Text(card.unit)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(PastelColor.muted.color)
            }
            Spacer(minLength: 8)
        }
        .padding(.vertical, 6)
    }
}

/// «!» of the record (FT-254): why, «Что я предположил», and «Да, верно», which takes it off with «Готово».
private struct RecordCardReview: View {
    let card: RecordCard

    var body: some View {
        Section {
            Text(RecordReview.unsureText)
            if let assumed = card.review?.assumed, !assumed.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text(RecordReview.assumedTitle)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    ForEach(assumed, id: \.self) { line in
                        Text(line)
                    }
                }
                .accessibilityElement(children: .combine)
            }
            Button(action: card.confirmReview) {
                Label("Да, верно", systemImage: "checkmark.circle")
            }
        } header: {
            Label("Проверить", systemImage: "exclamationmark.circle")
                .foregroundStyle(.orange)
        }
    }
}

/// «Всегда «Кафе» для «KORZINKA»» (roadmap №4): one tap, and the next payments there need no correction.
private struct RecordCardRule: View {
    let card: RecordCard
    let merchant: String
    let category: String

    var body: some View {
        Section {
            if card.ruleMade {
                Label("Всегда «\(category)» для «\(merchant)»", systemImage: "checkmark.circle.fill")
                    .foregroundStyle(PastelColor.ink.color)
            } else {
                Button {
                    Task { await card.makeRule() }
                } label: {
                    Label("Всегда «\(category)» для «\(merchant)»", systemImage: "wand.and.stars")
                }
                .disabled(card.isMakingRule)
            }
        } footer: {
            Text(card.ruleMade
                ? "Следующие оплаты и выписки этого магазина сразу попадут сюда. Правила — в настройках."
                : "Следующие оплаты и выписки этого магазина сразу попадут в эту категорию.")
        }
    }
}
