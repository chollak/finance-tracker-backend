import SwiftUI

/// The end, board «Выписка · готово»: how many operations went in, the expenses, income and moves with their sums, and
/// «Сверьте остаток» for every account the commit named, with its balance in Kapelka after it. «Сверить» opens the
/// balance check of the app (#640) — the balance in the bank typed, the difference written as an adjustment, with
/// «Вернуть».
struct StatementDoneScreen: View {
    let done: StatementFlow.Done
    /// «Выписка TBC и Payme · 18 ноя – 2 дек».
    let subtitle: String
    /// The first day of the statement: an account opened after it does not count the days before (FT-163).
    let firstDay: String?
    let book: StatementBook
    /// The balance check of the app, kept by the flow; `nil` — no «Сверить» (an app without the client).
    var checks: BalanceChecks?
    let close: () -> Void

    @State private var checking: BalanceCorrection?
    /// Accounts «Совпадает» was tapped for (#938): nothing to write, the row says so.
    @State private var matched: Set<String> = []
    @Environment(\.dynamicTypeSize) private var typeSize

    /// A row's text beside its sum or button; with accessibility type one under the other, or the label breaks letter
    /// by letter.
    private var rowLayout: AnyLayout {
        typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                heading
                totals
                if !done.committed.accounts.isEmpty {
                    StatementGroupHeading(
                        title: "Совпадает с банком?",
                        caption: "Сравните с остатком в приложении банка. Другая сумма — введите её, разница запишется корректировкой"
                    )
                    .padding(.top, 8)
                    accounts
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
        .background(PastelColor.background.color.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) {
            StatementBottom(note: nil, title: "Готово", enabled: true, action: close)
        }
        .sheet(item: $checking) { correction in
            BalanceCorrectionSheet(correction: correction) { adjustment in
                checks?.saved(adjustment, for: correction.target.id)
            }
        }
        .sensoryFeedback(.success, trigger: checks?.savedCount ?? 0)
        .sensoryFeedback(.warning, trigger: checks?.warningCount ?? 0)
    }

    private var count: Int {
        done.committed.expense.count + done.committed.income.count + done.committed.moves.count
    }

    /// «Записал 2 операции»; a receipt that only gave an Apple Pay payment its amount (#629) — «Дописал сумму».
    private var title: String {
        if count == 0, !done.filled.isEmpty { return "Дописал сумму оплаты" }
        if count == 0, done.waiting > 0 { return "Уже на телефоне" }
        return "Записал \(StatementText.operationsToDo(count))"
    }

    private var heading: some View {
        HStack(spacing: 14) {
            Image(systemName: "checkmark")
                .font(.title2.weight(.heavy))
                .foregroundStyle(PastelColor.mintInk.color)
                .frame(width: 56, height: 56)
                .background(PastelColor.pastel("mint").color, in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.title2.weight(.heavy))
                    .foregroundStyle(PastelColor.ink.color)
                Text(subtitle)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
            }
        }
        .padding(.vertical, 12)
        .accessibilityElement(children: .combine)
    }

    private var totals: some View {
        let committed = done.committed
        let candidates: [(String, String, String)?] = [
            committed.expense.count > 0
                ? ("Расходы", StatementText.operations(committed.expense.count),
                   MoneyText.format(minor: -committed.expense.amountMinor, currency: "UZS")) : nil,
            committed.income.count > 0
                ? ("Доходы", StatementText.operations(committed.income.count),
                   MoneyText.format(minor: committed.income.amountMinor, currency: "UZS", sign: .always)) : nil,
            committed.moves.count > 0
                ? ("Перемещения", "\(committed.moves.count) · не входят в расходы и доходы",
                   MoneyText.format(minor: committed.moves.amountMinor, currency: "UZS")) : nil,
            done.filled.isEmpty ? nil
                : ("Оплата Apple Pay", (done.filled.compactMap { $0.payment?.merchant } + ["сумма из чека, уйдёт с очередью"])
                    .joined(separator: " · "), ""),
            done.waiting > 0
                ? ("Оплата Apple Pay", "уже ждёт отправки — второй записи нет", "") : nil,
            done.takenOtherwise > 0
                ? ("Уже учтено иначе", "\(StatementText.operations(done.takenOtherwise)) — так, как записали раньше", "") : nil,
        ]
        let lines = candidates.compactMap { $0 }
        return StatementCard {
            ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                if index > 0 { StatementDivider() }
                rowLayout {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(line.0)
                            .font(.body.weight(.bold))
                            .foregroundStyle(PastelColor.ink.color)
                        Text(line.1)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(PastelColor.muted.color)
                    }
                    if !typeSize.isAccessibilitySize { Spacer(minLength: 8) }
                    StatementAmount(text: line.2, isIncome: line.0 == "Доходы")
                }
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
        }
    }

    private var accounts: some View {
        StatementCard {
            ForEach(Array(done.committed.accounts.enumerated()), id: \.element.id) { index, account in
                if index > 0 { StatementDivider() }
                rowLayout {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(account.name)
                            .font(.body.weight(.bold))
                            .foregroundStyle(PastelColor.ink.color)
                        Text("В Kapelka \(MoneyText.format(minor: balance(of: account), currency: account.currency))")
                            .font(.footnote.weight(.medium))
                            .monospacedDigit()
                            .foregroundStyle(PastelColor.muted.color)
                        if let line = checks?.line(of: account.id, currency: account.currency) {
                            Text(line)
                                .font(.footnote.weight(.semibold))
                                .monospacedDigit()
                                .foregroundStyle(PastelColor.ink.color)
                        }
                        if let warning = checks?.warning(of: account.id) {
                            Text(warning)
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(.red)
                        }
                        if let problem = checks?.problems[account.id] {
                            Text(problem)
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(.red)
                        }
                        if matched.contains(account.id) {
                            Label("Совпадает с банком", systemImage: "checkmark")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(PastelColor.income.color)
                        }
                        if let count = done.unanswered[account.id], count > 0, !isChecked(account.id) {
                            Text(StatementText.unanswered(count))
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(.red)
                        }
                        earlier(of: account)
                        if let opened = openedLater(account.id) {
                            Text("Остаток в Kapelka считается с \(StatementText.day(opened)) — траты раньше этого дня в него не входят")
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(PastelColor.muted.color)
                        }
                    }
                    if !typeSize.isAccessibilitySize { Spacer(minLength: 8) }
                    action(for: account)
                }
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
            }
        }
    }

    /// Checked on this screen: «Да» or an adjustment written.
    private func isChecked(_ accountId: String) -> Bool {
        matched.contains(accountId) || checks?.adjusted[accountId] != nil
    }

    /// The account's adjustments written after an operation written now (#976), each with «Вернуть её» — until the
    /// account is checked here: a new adjustment already holds the balance as the bank has it, and taking an old one
    /// back after it would put the balance off again.
    @ViewBuilder private func earlier(of account: StatementCommitted.Account) -> some View {
        if let checks {
            ForEach(account.earlierAdjustments) { adjustment in
                if checks.returned[adjustment.id] != nil {
                    Text("Корректировка \(StatementText.day(adjustment.date)) возвращена — теперь сверьте остаток")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(PastelColor.ink.color)
                } else if !isChecked(account.id) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(StatementText.earlierAdjustment(
                            day: adjustment.date,
                            amount: MoneyText.format(minor: adjustment.amountMinor, currency: account.currency, sign: .always)
                        ))
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.red)
                        Button("Вернуть её") { Task { await checks.undoEarlier(adjustment, of: account.id) } }
                            .buttonStyle(.pastelSecondary)
                            .disabled(checks.undoing.contains(adjustment.id))
                            .accessibilityHint("Удалит старую корректировку, остаток изменится на её сумму")
                    }
                }
            }
        }
    }

    private func balance(of account: StatementCommitted.Account) -> Int {
        checks?.balance(of: account.id, counted: account.balanceMinor) ?? account.balanceMinor
    }

    /// «Сверить» — the sheet of the app; «Вернуть» once an adjustment is written.
    @ViewBuilder private func action(for account: StatementCommitted.Account) -> some View {
        if let checks {
            if checks.adjusted[account.id]?.isWritten == true {
                Button("Вернуть") { Task { await checks.undo(account.id) } }
                    .buttonStyle(.pastelSecondary)
                    .disabled(checks.undoing.contains(account.id))
                    .accessibilityHint("Удалит корректировку, остаток станет прежним")
            } else if !matched.contains(account.id) {
                // One tap when it matches (#938); another amount — the sheet of the balance check
                HStack(spacing: 8) {
                    Button("Да") { matched.insert(account.id) }
                        .buttonStyle(.pastelSecondary)
                        .accessibilityLabel("Совпадает с банком")
                    Button("Другая") {
                        checking = checks.correction(for: BalanceTarget(
                            id: account.id, name: account.name, currency: account.currency, balanceMinor: balance(of: account)
                        ))
                    }
                    .buttonStyle(.pastelSecondary)
                    .accessibilityLabel("Другая сумма в банке")
                    .accessibilityHint("Ввести остаток, как в банке")
                }
            }
        }
    }

    /// The day the account was opened, when it is after the statement's first day: the records of the days before are
    /// in its history, not in its balance — «Карта» of a new user opens today (`statement-import.md`, «День открытия»).
    private func openedLater(_ id: String) -> String? {
        guard let opened = book.account(id)?.openingDate, let firstDay, opened.prefix(10) > firstDay.prefix(10) else {
            return nil
        }
        return opened
    }
}
