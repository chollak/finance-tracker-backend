import SwiftUI

/// The card on top of «Обзор» (#933): Пришло and Ушло with a bar each on one scale, and under a line what is left —
/// the three numbers Copilot's and Monarch's cash flow start with. A `primary` card, as the hero was.
struct AnalyticsSummaryCard: View {
    let summary: AnalyticsOverview.Summary

    @ScaledMetric(relativeTo: .largeTitle) private var netSize: CGFloat = 40

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(summary.label.prefix(1).uppercased() + summary.label.dropFirst())
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(PastelColor.onPrimaryMuted.color)
            line("Пришло", summary.income, minor: summary.incomeMinor, note: summary.incomeNote)
            line("Ушло", summary.expense, minor: summary.expenseMinor, note: summary.compare)
            Rectangle()
                .fill(PastelColor.heroTrack.color)
                .frame(height: 1)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline) {
                    Text(summary.netTitle)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(PastelColor.onPrimaryMuted.color)
                    Spacer(minLength: 8)
                    if let share = summary.netShare {
                        Text(share)
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(PastelColor.onPrimaryMuted.color)
                    }
                }
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(summary.net)
                        .font(.system(size: netSize, weight: .bold).monospacedDigit())
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                        .contentTransition(.numericText())
                    Text("сум")
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(PastelColor.onPrimaryMuted.color)
                }
            }
        }
        .foregroundStyle(PastelColor.onPrimary.color)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(20)
        .background(PastelColor.primary.color, in: RoundedRectangle(cornerRadius: PastelRadius.hero, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(summary.spoken)
        .motion(.smooth, value: summary)
    }

    private var scale: Int { max(1, summary.incomeMinor, summary.expenseMinor) }

    private func amountText(_ amount: String) -> some View {
        Text(amount)
            .font(.title3.weight(.bold).monospacedDigit())
            .contentTransition(.numericText())
    }

    private func line(_ title: String, _ amount: String, minor: Int, note: String?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            // Side by side while both fit whole, else the amount under the title: beside it «Пришло» broke into «При /
            // шло» on an SE with the largest type (#957)
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(title)
                        .font(.body.weight(.semibold))
                        .fixedSize()
                    Spacer(minLength: 8)
                    amountText(amount)
                        .fixedSize()
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.body.weight(.semibold))
                    amountText(amount)
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                }
            }
            GeometryReader { geometry in
                ZStack(alignment: .leading) {
                    Capsule().fill(PastelColor.heroTrack.color)
                    Capsule()
                        .fill(PastelColor.onPrimary.color)
                        .frame(width: minor > 0 ? max(6, geometry.size.width * Double(minor) / Double(scale)) : 0)
                }
            }
            .frame(height: 6)
            if let note {
                Text(note)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.onPrimaryMuted.color)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// «По месяцам» (#933): a pair of bars a period — came in, went out — on one scale, the period shown in full colour
/// and the others dimmed; a tap opens that period. Plain shapes, not Swift Charts: each column is a 44 pt button.
struct AnalyticsHistoryChart: View {
    let history: AnalyticsOverview.History
    let select: (AnalyticsPeriod) -> Void

    @ScaledMetric(relativeTo: .body) private var barsHeight: CGFloat = 120

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 14) {
                key("Пришло", PastelColor.income)
                key("Ушло", PastelColor.ink)
            }
            .font(PastelText.caption)
            .foregroundStyle(PastelColor.muted.color)
            .accessibilityHidden(true)
            HStack(alignment: .bottom, spacing: 4) {
                ForEach(history.columns) { column in
                    Button { select(column.period) } label: {
                        columnView(column)
                    }
                    .buttonStyle(.pressable)
                    .accessibilityLabel(column.spoken)
                    .accessibilityAddTraits(column.isSelected ? .isSelected : [])
                    .accessibilityHint(column.isSelected ? "" : "Открыть период")
                }
            }
        }
        .sensoryFeedback(.selection, trigger: history.columns.first(where: \.isSelected)?.id)
    }

    private func key(_ title: String, _ color: PastelColor) -> some View {
        HStack(spacing: 6) {
            Circle().fill(color.color).frame(width: 8, height: 8)
            Text(title)
        }
    }

    private func columnView(_ column: AnalyticsOverview.Column) -> some View {
        VStack(spacing: 6) {
            HStack(alignment: .bottom, spacing: 3) {
                bar(column.incomeMinor, PastelColor.income)
                bar(column.expenseMinor, PastelColor.ink)
            }
            .frame(height: barsHeight, alignment: .bottom)
            .opacity(column.isSelected ? 1 : 0.35)
            Text(column.label)
                .font(.footnote.weight(column.isSelected ? .heavy : .semibold))
                .foregroundStyle((column.isSelected ? PastelColor.ink : .muted).color)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .padding(.horizontal, 6)
                .frame(minHeight: 26)
                .background(column.isSelected ? PastelColor.track.color : .clear, in: Capsule())
        }
        .frame(maxWidth: .infinity, minHeight: 44)
        .contentShape(Rectangle())
    }

    private func bar(_ minor: Int, _ color: PastelColor) -> some View {
        let share = Double(minor) / Double(history.scaleMinor)
        return RoundedRectangle(cornerRadius: 4, style: .continuous)
            .fill(color.color)
            .frame(maxWidth: 16)
            .frame(height: minor > 0 ? max(3, barsHeight * share) : 0)
    }
}
