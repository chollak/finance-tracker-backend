import SwiftUI

/// «Последние операции» of Home (FT-111, `TransactionList.md`): the five newest records by day, «Все» opening «Записи».
/// Its own row for now: «Записи» moves to the copy in #483, and the two rows are made one after it.
struct HomeRecent: View {
    let days: [HomeSummary.Day]
    let openRecords: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Последние операции")
                    .font(.title3.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                Button(action: openRecords) {
                    HStack(spacing: 2) {
                        Text("Все")
                        Image(systemName: "chevron.right")
                            .font(.footnote.weight(.bold))
                            .accessibilityHidden(true)
                    }
                    .font(.subheadline.weight(.heavy))
                    .foregroundStyle(PastelColor.ink.color)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Все операции")
            }
            .padding(.top, 4)

            if days.isEmpty {
                HomeNote(text: HomeSummary.firstRecordHint)
            }
            ForEach(days) { day in
                VStack(alignment: .leading, spacing: 6) {
                    Text(day.title)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(PastelColor.muted.color)
                        .padding(.horizontal, 4)
                    VStack(spacing: 0) {
                        ForEach(day.rows) { row in
                            HomeRecordRow(row: row, action: openRecords)
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                }
            }
        }
    }
}

/// A record of Home: the category's circle with its letter, its name and the note, the amount — income green with «+».
/// With accessibility type the amount goes under the name: beside it the name broke letter by letter.
struct HomeRecordRow: View {
    let row: HomeSummary.Row
    let action: () -> Void

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Text(row.letter)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(PastelColor.pastelInk.color)
                    .frame(width: 40, height: 40)
                    .background(PastelColor.pastel(row.color).color, in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.needsReview ? "\(row.title)?" : row.title)
                        .font(.body.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                    if !row.caption.isEmpty {
                        Text(row.caption)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(PastelColor.muted.color)
                            .lineLimit(2)
                    }
                    if typeSize.isAccessibilitySize {
                        amount
                    }
                }
                Spacer(minLength: 8)
                if !typeSize.isAccessibilitySize {
                    amount
                        .layoutPriority(1)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 10)
            .frame(minHeight: 60)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint(row.needsReview ? "Категория на проверке. Открыть «Записи»" : "Открыть «Записи»")
    }

    private var amount: some View {
        Text(row.amount)
            .font(.body.weight(.bold).monospacedDigit())
            .foregroundStyle((row.isIncome ? PastelColor.income : .ink).color)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
    }
}
