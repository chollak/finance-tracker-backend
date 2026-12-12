import SwiftUI

/// «Настройки → Счета» (roadmap №6): every account with its balance as Home counts it, hidden ones last in `muted`. A
/// tap opens the account — its name and «Скрыть»; a swipe hides or shows it (the last visible one stays); «Новый счёт»
/// on top. Deleting stays in the Mini App: an account with records is hidden, not deleted.
struct AccountsView: View {
    @State var model: AccountsModel

    var body: some View {
        List {
            if let problem = model.problem {
                Text(problem)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.red)
            }
            Section {
                NavigationLink {
                    NewAccountForm(model: model)
                } label: {
                    Label("Новый счёт", systemImage: "plus")
                        .fontWeight(.semibold)
                        .foregroundStyle(PastelColor.ink.color)
                }
                .frame(minHeight: 44)
            }
            Section {
                ForEach(model.rows) { row in
                    NavigationLink {
                        AccountEditView(model: model, id: row.id)
                    } label: {
                        AccountRowLabel(row: row)
                    }
                    .swipeActions(edge: .trailing) {
                        if row.isHidden || model.canHide(row.id) {
                            Button(row.isHidden ? "Показать" : "Скрыть") {
                                Task { await model.apply(row.id, AccountChange(isHidden: !row.isHidden)) }
                            }
                            .tint(row.isHidden ? .green : .gray)
                        }
                    }
                }
            } footer: {
                Text("Скрытый счёт не входит в «Всего» и не предлагается при записи; его операции остаются.")
            }
        }
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle("Счета")
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
        .refreshable { await model.load() }
    }
}

private struct AccountRowLabel: View {
    let row: AccountRow

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                // The largest type (#957): side by side the name and the balance broke a letter a line on an SE —
                // «Ка / рта / ТВ / С». Under each other, the whole width each; the circle gives its width up
                VStack(alignment: .leading, spacing: 4) {
                    names
                    balance
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                HStack(spacing: 12) {
                    Image(systemName: row.symbol)
                        .font(.body.weight(.medium))
                        .foregroundStyle(PastelColor.ink.color)
                        .frame(width: 36, height: 36)
                        .background(PastelColor.track.color, in: Circle())
                        .opacity(row.isHidden ? 0.4 : 1)
                        .accessibilityHidden(true)
                    names
                    Spacer(minLength: 8)
                    // One line, as every other row (#964): «1 291 000 / сум» broke beside a long name — the name wraps
                    balance
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var names: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(row.name)
                .font(.body.weight(.semibold))
                .foregroundStyle((row.isHidden ? PastelColor.muted : PastelColor.ink).color)
            Text(row.isHidden ? "\(row.kindName) · скрыт" : row.kindName)
                .font(.footnote)
                .foregroundStyle(PastelColor.muted.color)
        }
    }

    @ViewBuilder
    private var balance: some View {
        if let balance = row.balanceMinor {
            Text(MoneyText.format(minor: balance, currency: row.currency))
                .font(.body.weight(.semibold).monospacedDigit())
                .foregroundStyle((row.isHidden ? PastelColor.muted : PastelColor.ink).color)
        }
    }
}

/// One account: its name, and «Скрыть» / «Показать».
private struct AccountEditView: View {
    let model: AccountsModel
    let id: String

    @State private var name = ""
    @State private var busy = false
    @Environment(\.dismiss) private var dismiss

    private var account: AccountRow? { model.account(id) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                AccountNameField(name: $name)
                if let problem = model.problem {
                    Text(problem)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.red)
                }
                Button(busy ? "Сохраняю…" : "Сохранить", action: rename)
                    .buttonStyle(.pastelPrimary)
                    .disabled(busy || renamed == nil)
                if let account, account.isHidden || model.canHide(id) {
                    Button(account.isHidden ? "Показать счёт" : "Скрыть счёт") {
                        send(AccountChange(isHidden: !account.isHidden))
                    }
                    .font(.body.weight(.semibold))
                    .foregroundStyle(PastelColor.ink.color)
                    .frame(maxWidth: .infinity, minHeight: 52)
                    .background(PastelColor.card.color, in: Capsule())
                    .disabled(busy)
                    Text(account.isHidden
                        ? "Счёт снова войдёт в «Всего» и в выбор при записи."
                        : "Операции останутся, счёт пропадёт из «Всего» и из выбора при записи.")
                        .font(.footnote)
                        .foregroundStyle(PastelColor.muted.color)
                }
            }
            .padding(16)
        }
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle(account?.name ?? "Счёт")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { name = account?.name ?? "" }
    }

    private var renamed: String? {
        guard let cleaned = NewAccount.clean(name), cleaned != account?.name else { return nil }
        return cleaned
    }

    private func rename() {
        guard let renamed else { return }
        send(AccountChange(name: renamed))
    }

    private func send(_ change: AccountChange) {
        busy = true
        Task {
            let saved = await model.apply(id, change)
            busy = false
            if saved { dismiss() }
        }
    }
}

/// «Новый счёт»: name, card or cash, сум or dollars, and how much is on it now.
private struct NewAccountForm: View {
    let model: AccountsModel

    @State private var name = ""
    @State private var kind = "card"
    @State private var currency = "UZS"
    @State private var balance = ""
    @State private var busy = false
    @Environment(\.dismiss) private var dismiss

    private var account: NewAccount? {
        guard let cleaned = NewAccount.clean(name), let minor = NewAccount.minor(balance) else { return nil }
        return NewAccount(kind: kind, name: cleaned, currency: currency, openingBalanceMinor: minor)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                AccountNameField(name: $name)
                Picker("Вид", selection: $kind) {
                    Text("Карта").tag("card")
                    Text("Наличные").tag("cash")
                }
                .pickerStyle(.segmented)
                Picker("Валюта", selection: $currency) {
                    Text("Сумы").tag("UZS")
                    Text("Доллары").tag("USD")
                }
                .pickerStyle(.segmented)
                Text("Сколько на нём сейчас")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(PastelColor.muted.color)
                HStack(spacing: 8) {
                    TextField("0", text: $balance)
                        .keyboardType(.numbersAndPunctuation)
                        .font(.body.weight(.bold).monospacedDigit())
                        .foregroundStyle(PastelColor.ink.color)
                    Text(currency == "USD" ? "$" : "сум")
                        .foregroundStyle(PastelColor.muted.color)
                }
                .padding(.horizontal, 16)
                .frame(minHeight: 52)
                .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                Text("Это начальный остаток на сегодня, не доход. Долг по карте — с минусом.")
                    .font(.footnote)
                    .foregroundStyle(PastelColor.muted.color)
                if let problem = model.problem {
                    Text(problem)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.red)
                }
                Button(busy ? "Добавляю…" : "Добавить счёт", action: create)
                    .buttonStyle(.pastelPrimary)
                    .disabled(busy || account == nil)
            }
            .padding(16)
        }
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle("Новый счёт")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func create() {
        guard let account else { return }
        busy = true
        Task {
            let added = await model.create(account)
            busy = false
            if added { dismiss() }
        }
    }
}

private struct AccountNameField: View {
    @Binding var name: String

    var body: some View {
        TextField("Название, например «Humo»", text: $name)
            .font(.body.weight(.bold))
            .foregroundStyle(PastelColor.ink.color)
            .padding(.horizontal, 16)
            .frame(minHeight: 52)
            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .onChange(of: name) { _, typed in
                if typed.count > NewAccount.nameLimit { name = String(typed.prefix(NewAccount.nameLimit)) }
            }
    }
}
