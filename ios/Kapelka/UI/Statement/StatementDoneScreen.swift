import SwiftUI

/// The end, board «Выписка · готово»: how many operations went in, the expenses, income and moves with their sums, and
/// «Сверьте остаток» for every account the commit named, with its balance in Kapelka after it. The app has no balance
/// correction of its own yet: «Сверить» opens the account in the Mini App, where «Сверить остаток» writes it (#628).
struct StatementDoneScreen: View {
    let done: StatementFlow.Done
    /// «Выписка TBC и Payme · 18 ноя – 2 дек».
    let subtitle: String
    /// The first day of the statement: an account opened after it does not count the days before (FT-163).
    let firstDay: String?
    let book: StatementBook
    /// The account in the Mini App; `nil` without the server's address.
    let accountPage: (String) -> URL?
    let close: () -> Void

    @Environment(\.openURL) private var openURL

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                heading
                totals
                if !done.committed.accounts.isEmpty {
                    StatementGroupHeading(
                        title: "Сверьте остаток",
                        caption: "Другая сумма в банке — «Сверить» откроет счёт в Mini App, там её и запишите"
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
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(line.0)
                            .font(.body.weight(.bold))
                            .foregroundStyle(PastelColor.ink.color)
                        Text(line.1)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(PastelColor.muted.color)
                    }
                    Spacer(minLength: 8)
                    StatementAmount(text: line.2, isIncome: line.0 == "Доходы")
                }
                .padding(.vertical, 12)
                .frame(minHeight: 60)
                .accessibilityElement(children: .combine)
            }
        }
    }

    private var accounts: some View {
        StatementCard {
            ForEach(Array(done.committed.accounts.enumerated()), id: \.element.id) { index, account in
                if index > 0 { StatementDivider() }
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(account.name)
                            .font(.body.weight(.bold))
                            .foregroundStyle(PastelColor.ink.color)
                        Text("В Kapelka \(MoneyText.format(minor: account.balanceMinor, currency: account.currency))")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(PastelColor.muted.color)
                        if let opened = openedLater(account.id) {
                            Text("Счёт открыт \(StatementText.day(opened)): дни до этого в остаток не входят")
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(PastelColor.muted.color)
                        }
                    }
                    Spacer(minLength: 8)
                    if let page = accountPage(account.id) {
                        Button("Сверить") { openURL(page) }
                            .buttonStyle(.pastelSecondary)
                            .accessibilityHint("Откроет счёт в Mini App")
                    }
                }
                .padding(.vertical, 12)
                .frame(minHeight: 60)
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
