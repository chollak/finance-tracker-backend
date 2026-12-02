import SwiftUI

/// The balance card of Home (`docs/pastel/components/BalanceCard.md`, the Mini App's `BalanceCard`): `primary` — dark in
/// the light theme, light in the dark one; the default account large, «Всего на N счетах» opening the accounts inside
/// the card, and the share of the month's income spent with its bar.
struct HomeBalanceCard: View {
    let card: HomeSummary.Card

    @State private var expanded = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .largeTitle) private var amountSize: CGFloat = 46

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            VStack(alignment: .leading, spacing: 6) {
                Text(card.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(PastelColor.onPrimaryMuted.color)
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(card.amount)
                        .font(.system(size: amountSize, weight: .bold).monospacedDigit())
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                    Text(card.unit)
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(PastelColor.onPrimaryMuted.color)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)

            if let total = card.total {
                totalButton(total)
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

    private func totalButton(_ total: HomeSummary.Line) -> some View {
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
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                    chevron
                }
            }
            .font(.subheadline.weight(.semibold))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // Without its unit beside the сум account shown large
        .accessibilityLabel("\(total.label): \(total.value.hasSuffix("USD") || total.value.hasSuffix("сум") ? total.value : "\(total.value) сум")")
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
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(card.accounts.enumerated()), id: \.offset) { _, account in
                HStack(spacing: 12) {
                    Text(account.label)
                        .foregroundStyle(PastelColor.onPrimaryMuted.color)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    Text(account.value)
                        .fontWeight(.bold)
                        .monospacedDigit()
                }
                .font(.subheadline)
                .accessibilityElement(children: .combine)
            }
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder private var share: some View {
        switch card.share {
        case let .hint(text):
            Text(text)
                .font(.footnote.weight(.medium))
                .foregroundStyle(PastelColor.onPrimaryMuted.color)
        case let .share(lead, percent, tail, bar):
            shareLine(bar: bar, text: Text("\(lead) ") + Text(percent).fontWeight(.heavy).foregroundColor(PastelColor.onPrimary.color) + Text(" \(tail)"))
        case let .over(lead, amount):
            shareLine(bar: 100, text: Text("\(lead)\u{00A0}") + Text(amount).fontWeight(.heavy).foregroundColor(PastelColor.onPrimary.color))
        }
    }

    private func shareLine(bar: Int, text: Text) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            GeometryReader { geometry in
                ZStack(alignment: .leading) {
                    Capsule().fill(PastelColor.heroTrack.color)
                    Capsule().fill(PastelColor.heroFill.color)
                        .frame(width: geometry.size.width * CGFloat(bar) / 100)
                }
            }
            .frame(height: 8)
            .accessibilityHidden(true)
            text
                .font(.footnote.weight(.medium))
                .foregroundStyle(PastelColor.onPrimaryMuted.color)
        }
    }
}
