import SwiftUI

/// «Карты → счета» of the settings (#415): each card, its account and its currency, and the line under the account.
/// The account is chosen on a screen of its own (#433): there a long name and the largest type are shown whole, which
/// the system's menu cuts after the second line.
struct CardAccountsSection: View {
    let form: CardAccountsForm

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        Section {
            if form.rows.isEmpty {
                Text("Карта появится здесь после первой оплаты Apple Pay.")
                    .foregroundStyle(.secondary)
            } else {
                listState
            }
            // A row of its own for each control: in one row the list gave a tap on «Счёт» to the menu «Валюта», and the
            // account could not be chosen (Шукур, 2026-12-07)
            ForEach(form.rows) { row in
                Text(row.card)
                    .font(.headline)
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button("Удалить", role: .destructive) { remove(row.card) }
                    }
                accountField(row)
                if let note = form.note(for: row.card) {
                    CardAccountNoteLine(note: note)
                        // The note's icon would move the row's separator in to the note's text
                        .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
                }
                wrapping("Валюта", value: Self.currencyLabel(row.currency)) {
                    Picker("Валюта", selection: currency(of: row)) {
                        ForEach([PaymentCurrency?.none, .uzs, .usd], id: \.self) { currency in
                            Text(Self.currencyLabel(currency)).tag(currency)
                        }
                    }
                }
            }
        } header: {
            Text("Карты → счета")
        } footer: {
            // Only beside cards: with none the note above says it all (#890)
            if !form.rows.isEmpty {
                Text("Без счёта оплата ляжет на основной счёт с пометкой «Проверить».")
            }
        }
    }

    /// Over the cards: the list of accounts is on its way, or why it did not come.
    @ViewBuilder private var listState: some View {
        switch form.list {
        case .loading:
            HStack(spacing: 8) {
                ProgressView()
                Text("Загружаю счета…")
                    .foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
        case .loaded:
            EmptyView()
        case let .failed(failure):
            Text(CardAccountsForm.failureText(failure))
            Button("Повторить") {
                Task { await form.retry() }
            }
        }
    }

    /// The card's account: chosen from the server's accounts; typed by hand while they are away; as saved while they
    /// are on their way.
    @ViewBuilder
    private func accountField(_ row: CardAccount) -> some View {
        switch form.list {
        case .loading:
            LabeledContent("Счёт", value: row.account.isEmpty ? "Не выбран" : row.account)
        case let .loaded(accounts):
            NavigationLink {
                CardAccountPicker(form: form, card: row.card, accounts: accounts)
            } label: {
                CardAccountValue(title: "Счёт", value: form.selectionLabel(of: row.card), stacked: stacked)
            }
        case .failed:
            // Under its title: a long saved name wraps instead of being cut (#433)
            VStack(alignment: .leading, spacing: 4) {
                Text("Счёт")
                    .accessibilityHidden(true)
                TextField("Имя счёта", text: Binding(
                    get: { row.account },
                    set: { form.type($0, for: row.card) }
                ), axis: .vertical)
                .lineLimit(1...6)
                .autocorrectionDisabled()
                .accessibilityLabel("Счёт")
            }
        }
    }

    /// A card swiped away; «Сохранить» removes it.
    private func remove(_ card: String) {
        guard let index = form.rows.firstIndex(where: { $0.card == card }) else { return }
        form.remove(at: IndexSet(integer: index))
    }

    /// At the accessibility type sizes the value goes under its title, whole.
    private var stacked: Bool { dynamicTypeSize.isAccessibilitySize }

    /// A picker of a card's row. At the accessibility type sizes the system's picker cuts its value in the middle
    /// («Как в…умме»): there the same choice opens from a menu under the title, its value wrapping and the menu's sign
    /// after its last word, not after the first line (#433).
    @ViewBuilder
    private func wrapping(_ title: String, value: String, @ViewBuilder picker: () -> some View) -> some View {
        if stacked {
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .accessibilityHidden(true)
                Menu {
                    picker()
                } label: {
                    Text("\(value) \(Image(systemName: "chevron.up.chevron.down"))")
                        .multilineTextAlignment(.leading)
                }
                .accessibilityLabel(title)
                .accessibilityValue(value)
            }
        } else {
            picker()
        }
    }

    static func currencyLabel(_ currency: PaymentCurrency?) -> String {
        switch currency {
        case nil: "Как в сумме"
        case .uzs: "Сум"
        case .usd: "Доллар"
        }
    }

    private func currency(of row: CardAccount) -> Binding<PaymentCurrency?> {
        Binding(
            get: { row.currency },
            set: { form.setCurrency($0, for: row.card) }
        )
    }
}

/// «Счёт» and the account chosen, whole: side by side, or the value under the title at the largest type.
struct CardAccountValue: View {
    let title: String
    let value: String
    let stacked: Bool

    var body: some View {
        Group {
            if stacked {
                column
            } else {
                // Side by side while the value fits on one line; a long name goes under the title, whole
                ViewThatFits(in: .horizontal) {
                    LabeledContent(title) {
                        Text(value)
                            .lineLimit(1)
                            .fixedSize()
                    }
                    column
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(value)
    }

    private var column: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
            Text(value)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The line under a card's account. VoiceOver names its sign too (#433): «Внимание» before a warning.
struct CardAccountNoteLine: View {
    let note: CardAccountNote

    var body: some View {
        Label {
            // Whole at the largest type too: a tall row would cut its last line («Нужно прове…»)
            Text(note.text)
                .fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: note.isWarning ? "exclamationmark.circle" : "info.circle")
                .foregroundStyle(note.isWarning ? Color.orange : Color.secondary)
        }
        .font(.footnote)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Self.spoken(note))
    }

    static func spoken(_ note: CardAccountNote) -> String {
        note.isWarning ? "Внимание. \(note.text)" : note.text
    }
}

/// The choice of a card's account: «Не выбран», a saved name that is no account on offer, and the visible accounts
/// with their currency — each whole, however long and however large the type (#433).
struct CardAccountPicker: View {
    let form: CardAccountsForm
    let card: String
    let accounts: [RecordAccount]

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            Section {
                option("Не выбран", .none)
                if let stale = form.staleLabel(of: card) {
                    option(stale, .stale)
                }
                ForEach(accounts) { account in
                    option(CardAccountChoice.label(account), .account(account.id))
                }
            } header: {
                Text(card)
            }
        }
        .navigationTitle("Счёт")
        .navigationBarTitleDisplayMode(.inline)
    }

    /// A stale name is only shown: it cannot be chosen again.
    private func option(_ label: String, _ selection: CardAccountsForm.Selection) -> some View {
        let isSelected = form.selection(of: card) == selection
        return Button {
            form.choose(selection, for: card)
            dismiss()
        } label: {
            HStack(alignment: .firstTextBaseline) {
                Text(label)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if isSelected {
                    Image(systemName: "checkmark")
                        .foregroundStyle(.tint)
                }
            }
            .contentShape(Rectangle())
        }
        .foregroundStyle(.primary)
        .disabled(selection == .stale)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}
