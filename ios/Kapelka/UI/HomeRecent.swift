import SwiftUI

/// «Последние операции» of Home (FT-111, `TransactionList.md`): the five newest records by day, «Все» opening «Записи».
/// The row is the one of «Записи» (`RecordLineView`, #499); a tap opens «Записи».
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
                            Button(action: openRecords) {
                                RecordLineView(line: row.line)
                                    .padding(.horizontal, 8)
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint(
                                row.needsReview ? "Категория на проверке. Открыть «Записи»" : "Открыть «Записи»"
                            )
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
