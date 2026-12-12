import SwiftUI

/// The balance card of Home (`docs/pastel/components/BalanceCard.md`, the Mini App's `BalanceCard`): `primary` — dark in
/// the light theme, light in the dark one; with two accounts and more «Всего на N счетах» large and the default account
/// under it opening the accounts inside the card (UI/UX audit 2026-12: one account large read as all the money), and
/// the share of the month's income spent with its bar. A tap on the account shown large or on one of the card opened
/// checks its balance against the bank's (#670, «Сверить остаток»).
struct HomeBalanceCard: View {
    let card: HomeSummary.Card
    /// «Сверить остаток» of an account; `nil` — the screenshots of the boards, an app without the client.
    var check: ((HomeSummary.AccountLine) -> Void)? = nil
    /// The accounts checked from Home: the adjustment each got, with «Вернуть».
    var checks: BalanceChecks? = nil
    /// «План месяца» (roadmap №7): the line under the balance opens it; `nil` — the screenshots.
    var openPlan: (() -> Void)? = nil

    @State private var expanded: Bool

    /// `expanded` — the accounts open from the start: the screenshots.
    init(
        card: HomeSummary.Card, check: ((HomeSummary.AccountLine) -> Void)? = nil, checks: BalanceChecks? = nil,
        expanded: Bool = false, openPlan: (() -> Void)? = nil
    ) {
        self.card = card
        self.check = check
        self.checks = checks
        self.openPlan = openPlan
        _expanded = State(initialValue: expanded)
    }
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .largeTitle) private var amountSize: CGFloat = 46

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            header
            if let main = card.main {
                checkStatus(of: main)
            }

            if let line = card.accountsLine {
                accountsButton(line)
            }
            if let note = card.missingRateNote {
                Text(note)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.onPrimaryMuted.color)
            }
            if expanded {
                accountList
            }
            share
                .padding(.top, 10)
        }
        .foregroundStyle(PastelColor.onPrimary.color)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(20)
        .background(PastelColor.primary.color, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
    }

    @ViewBuilder private var header: some View {
        let face = VStack(alignment: .leading, spacing: 6) {
            Text(card.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(PastelColor.onPrimaryMuted.color)
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(card.amount)
                    .font(.system(size: amountSize, weight: .bold).monospacedDigit())
                    .contentTransition(.numericText())
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                Text(card.unit)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(PastelColor.onPrimaryMuted.color)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if let main = card.main, let check {
            Button { check(main) } label: { face.contentShape(Rectangle()) }
                .buttonStyle(.pressable)
                .accessibilityElement(children: .combine)
                .accessibilityHint("Сверить остаток с банком")
        } else {
            face
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
        }
    }

    private func accountsButton(_ total: HomeSummary.Line) -> some View {
        Button {
            withAnimation(.easeOut(duration: 0.15)) { expanded.toggle() }
        } label: {
            // With accessibility type the amount goes under the label: beside it, it broke in two
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 12))
            layout {
                Text(total.label)
                    .foregroundStyle(PastelColor.onPrimaryMuted.color)
                if !typeSize.isAccessibilitySize {
                    Spacer(minLength: 0)
                }
                HStack(spacing: 12) {
                    Text(total.value)
                        .fontWeight(.bold)
                        .monospacedDigit()
                        .contentTransition(.numericText())
                        .lineLimit(1)
                        // Whole on an SE with the largest type (#957): «42 508… сум» lost its digits at 0.6
                        .minimumScaleFactor(typeSize.isAccessibilitySize ? 0.4 : 0.6)
                    chevron
                }
            }
            .font(.subheadline.weight(.semibold))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel("\(total.label): \(total.value)")
        .accessibilityValue(expanded ? "открыто" : "закрыто")
        .accessibilityHint("Показать остатки по счетам")
    }

    private var chevron: some View {
        Image(systemName: "chevron.down")
            .font(.footnote.weight(.bold))
            .foregroundStyle(PastelColor.onPrimaryMuted.color)
            .rotationEffect(.degrees(expanded ? 180 : 0))
            .accessibilityHidden(true)
    }

    private var accountList: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(card.accounts) { account in
                VStack(alignment: .leading, spacing: 2) {
                    accountRow(account)
                    // The account shown large has its line under the amount
                    if account.id != card.main?.id {
                        checkStatus(of: account)
                    }
                }
            }
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder private func accountRow(_ account: HomeSummary.AccountLine) -> some View {
        // With accessibility type the amount goes under the name, whole: shrunk to fit beside it, the amounts of the
        // rows came out each of its own size
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 12))
        let face = layout {
            Text(account.label)
                .foregroundStyle(PastelColor.onPrimaryMuted.color)
                .lineLimit(1)
            if !typeSize.isAccessibilitySize {
                Spacer(minLength: 0)
            }
            Text(account.value)
                .fontWeight(.bold)
                .monospacedDigit()
                .contentTransition(.numericText())
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .font(.subheadline)
        if let check {
            Button { check(account) } label: { face.frame(minHeight: 44).contentShape(Rectangle()) }
                .buttonStyle(.pressable)
                .accessibilityElement(children: .combine)
                .accessibilityHint("Сверить остаток с банком")
        } else {
            face
                .accessibilityElement(children: .combine)
        }
    }

    /// «Сверено · корректировка +50 000 сум» with «Вернуть», once the account is checked from Home.
    @ViewBuilder private func checkStatus(of account: HomeSummary.AccountLine) -> some View {
        if let checks, let line = checks.line(of: account.id, currency: account.currency) {
            HomeBalanceCheckLine(
                line: line,
                warning: checks.warning(of: account.id) ?? checks.problems[account.id],
                canUndo: checks.adjusted[account.id]?.isWritten == true,
                undoing: checks.undoing.contains(account.id),
                undo: { Task { await checks.undo(account.id) } }
            )
        }
    }

    @ViewBuilder private var share: some View {
        if let plan = card.plan {
            planLine(plan)
        } else {
            VStack(alignment: .leading, spacing: 10) {
                shareOfIncome
                if let openPlan {
                    Button("Задать план месяца", action: openPlan)
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(PastelColor.onPrimary.color)
                        .padding(.horizontal, 16)
                        .frame(minHeight: 44)
                        .background(PastelColor.heroTrack.color, in: Capsule())
                        .buttonStyle(.plain)
                        .accessibilityHint("Сколько тратить в месяц — и сколько можно сегодня")
                }
            }
        }
    }

    /// «Потрачено 1 200 000 из 3 000 000 сум» over the plan's bar, and «Можно ещё 180 000 сум в день до 31 декабря»
    /// (#815); a tap changes the plan.
    @ViewBuilder private func planLine(_ plan: MonthPlan) -> some View {
        let face = VStack(alignment: .leading, spacing: 8) {
            Text(plan.spent)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(PastelColor.onPrimaryMuted.color)
                .monospacedDigit()
                .contentTransition(.numericText())
            GeometryReader { geometry in
                ZStack(alignment: .leading) {
                    Capsule().fill(PastelColor.heroTrack.color)
                    Capsule().fill(PastelColor.heroFill.color)
                        .frame(width: geometry.size.width * CGFloat(plan.bar) / 100)
                }
            }
            .frame(height: 8)
            .accessibilityHidden(true)
            (Text("\(plan.lead)\u{00A0}") + Text(plan.amount).fontWeight(.heavy).foregroundColor(PastelColor.onPrimary.color)
                + Text(plan.tail.map { " \($0)" } ?? ""))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(PastelColor.onPrimaryMuted.color)
                .monospacedDigit()
                .contentTransition(.numericText())
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if let openPlan {
            Button(action: openPlan) { face.contentShape(Rectangle()) }
                .buttonStyle(.pressable)
                .accessibilityElement(children: .combine)
                .accessibilityHint("Изменить план месяца")
        } else {
            face.accessibilityElement(children: .combine)
        }
    }

    @ViewBuilder private var shareOfIncome: some View {
        switch card.share {
        case let .hint(text):
            Text(text)
                .font(.footnote.weight(.medium))
                .foregroundStyle(PastelColor.onPrimaryMuted.color)
        case let .share(lead, percent, tail, bar):
            shareLine(bar: bar, text: Text("\(lead) ") + Text(percent).fontWeight(.heavy).foregroundColor(PastelColor.onPrimary.color) + Text(" \(tail)"))
        case let .over(lead, amount):
            // No bar over the income (#968): a full mint bar read «всё хорошо» beside an overspend
            shareLine(bar: nil, text: Text("\(lead)\u{00A0}") + Text(amount).fontWeight(.heavy).foregroundColor(PastelColor.onPrimary.color))
        }
    }

    private func shareLine(bar: Int?, text: Text) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let bar {
                GeometryReader { geometry in
                    ZStack(alignment: .leading) {
                        Capsule().fill(PastelColor.heroTrack.color)
                        Capsule().fill(PastelColor.heroFill.color)
                            .frame(width: geometry.size.width * CGFloat(bar) / 100)
                    }
                }
                .frame(height: 8)
                .accessibilityHidden(true)
            }
            text
                .font(.footnote.weight(.medium))
                .foregroundStyle(PastelColor.onPrimaryMuted.color)
        }
    }
}

/// What a check from Home wrote (#670): the line, a warning or why «Вернуть» did not go, and «Вернуть» itself — the
/// adjustment deleted, the balance as it was.
private struct HomeBalanceCheckLine: View {
    let line: String
    let warning: String?
    let canUndo: Bool
    let undoing: Bool
    let undo: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(line)
                .font(.footnote.weight(.semibold))
                .monospacedDigit()
            if let warning {
                Text(warning)
                    .font(.footnote.weight(.medium))
            }
            if canUndo {
                Button("Вернуть", action: undo)
                    .font(.footnote.weight(.bold))
                    .padding(.horizontal, 16)
                    .frame(minHeight: 44)
                    .background(PastelColor.heroTrack.color, in: Capsule())
                    .buttonStyle(.plain)
                    .disabled(undoing)
                    .accessibilityHint("Удалит корректировку, остаток станет прежним")
            }
        }
        .foregroundStyle(PastelColor.onPrimary.color)
        .padding(.bottom, 4)
    }
}
