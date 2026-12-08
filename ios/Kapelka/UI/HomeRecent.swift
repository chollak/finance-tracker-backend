import SwiftUI

/// «Последние операции» of Home (FT-111, `TransactionList.md`): the five newest records by day, «Все» opening «Записи».
/// The row is the one of «Записи» (`RecordLineView`, #499); a tap opens the record card over Home, a long press its menu
/// (#653) — without the list (the screenshots) a tap opens «Записи».
struct HomeRecent: View {
    let days: [HomeSummary.Day]
    let openRecords: () -> Void
    var records: RecordsList?

    var body: some View {
        TabSection {
            SectionHeader("Последние операции") {
                SectionLink(title: "Все", label: "Все операции", action: openRecords)
            }
        } content: {
            if days.isEmpty {
                HomeNote(text: HomeSummary.firstRecordHint)
            }
            ForEach(days) { day in
                VStack(alignment: .leading, spacing: PastelSpace.xs) {
                    DayTitle(text: day.title)
                    VStack(spacing: 0) {
                        ForEach(day.rows) { row in
                            Button {
                                open(row.id)
                            } label: {
                                RecordLineView(line: row.line)
                                    .padding(.horizontal, 8)
                            }
                            .buttonStyle(.rowPress(cornerRadius: PastelRadius.row))
                            .accessibilityHint(
                                row.needsReview ? "Категория на проверке. Изменить запись" : "Изменить запись"
                            )
                            .contextMenu {
                                if let records {
                                    RecordRowMenu(list: records, id: row.id, place: .home)
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: PastelRadius.card, style: .continuous))
                }
            }
        }
    }

    private func open(_ id: String) {
        guard let records, records.record(id: id) != nil else {
            openRecords()
            return
        }
        records.openCard(for: id, place: .home)
    }
}
