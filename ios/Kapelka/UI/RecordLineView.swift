import SwiftUI

/// One row of a record in Pastel (#499; `TransactionList.md`, boards «История» and «Главная»): the category's circle
/// with its letter on its pastel, the name, the caption under it, the amount — expenses `ink` with «−», income green
/// with «+». «Проверить» is a mark after the name. Sizes of the boards (#508): the name and the amount 15 pt
/// (`.subheadline`), the caption 13 pt (`.footnote`) on one line. The same row in «Записи» and in «Последние операции» of Home; the
/// list around it gives the card and the tap. At the accessibility sizes the amount goes under the name: beside it the
/// name broke letter by letter (FT-220 review, #482).
struct RecordLineView: View {
    let line: RecordLine

    @Environment(\.dynamicTypeSize) private var typeSize
    /// The circle grows with the type, up to 60 pt: at the largest sizes 40 pt looked tiny beside the name (UX audit
    /// 2026-12-06).
    @ScaledMetric(relativeTo: .subheadline) private var scaledCircle: CGFloat = 40

    /// The row's height on the boards (`size-row`).
    static let minHeight: CGFloat = 60
    /// The circle of the category (`TransactionList.md`: 40px).
    static let circle: CGFloat = 40

    var body: some View {
        let stacked = RecordRowLayout.stacks(at: typeSize)
        HStack(spacing: 12) {
            // At the accessibility sizes the circle gives its width to the name: beside it, on an SE, «Транспорт» broke
            // into «Транспор / т» (#957). The name says the category
            if !stacked {
                Text(line.letter)
                    .font(.subheadline.weight(.heavy))
                    .foregroundStyle(PastelColor.pastelInk.color)
                    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                    .frame(width: min(scaledCircle, 60), height: min(scaledCircle, 60))
                    .background(PastelColor.pastel(line.color).color, in: Circle())
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    // `type-body-strong`: 15 pt bold, as the boards' name
                    Text(line.name)
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                        .lineLimit(stacked ? 3 : 1)
                    if line.needsReview {
                        Image(systemName: "exclamationmark.circle")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.orange)
                    }
                }
                if !line.caption.isEmpty {
                    // 13 pt, one line cut with «…» as on the boards; at the accessibility sizes two
                    Text(line.caption)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(PastelColor.muted.color)
                        .lineLimit(stacked ? 2 : 1)
                }
                if stacked {
                    amount
                }
            }
            Spacer(minLength: 8)
            if !stacked {
                amount
                    .layoutPriority(1)
            }
        }
        .padding(.vertical, 8)
        .frame(minHeight: Self.minHeight)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(line.spoken)
    }

    /// Never cut: digit groups hold together with non-breaking spaces, and the amount shrinks rather than loses digits.
    private var amount: some View {
        Text(line.amount)
            .font(.subheadline.weight(.heavy).monospacedDigit())
            .foregroundStyle((line.isIncome ? PastelColor.income : .ink).color)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
    }
}

extension HomeSummary.Row {
    /// Home's row in the shared form: the note alone under the name, as the board «Главная».
    var line: RecordLine {
        RecordLine(
            name: title,
            caption: caption,
            color: color,
            amount: amount,
            spokenAmount: amount,
            isIncome: isIncome,
            needsReview: needsReview
        )
    }
}
