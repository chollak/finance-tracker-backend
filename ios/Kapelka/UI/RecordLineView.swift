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

    /// The row's height on the boards (`size-row`).
    static let minHeight: CGFloat = 60
    /// The circle of the category (`TransactionList.md`: 40px).
    static let circle: CGFloat = 40

    var body: some View {
        let stacked = RecordRowLayout.stacks(at: typeSize)
        HStack(spacing: 12) {
            Text(line.letter)
                .font(.subheadline.weight(.heavy))
                .foregroundStyle(PastelColor.pastelInk.color)
                .frame(width: Self.circle, height: Self.circle)
                .background(PastelColor.pastel(line.color).color, in: Circle())
                // The circle does not grow with the type: it is the category's sign, not text to read
                .dynamicTypeSize(...DynamicTypeSize.xLarge)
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
            // Сумы go without the unit on screen, another currency with its code; VoiceOver says the unit
            spokenAmount: amount.last?.isLetter == true
                ? amount : amount + MoneyText.nonBreakingSpace + MoneyText.unit("UZS"),
            isIncome: isIncome,
            needsReview: needsReview
        )
    }
}
