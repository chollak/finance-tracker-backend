import SwiftUI

/// «Проверить · 3» on Home (#657): a card like the queue's line; a tap pushes the list.
struct HomeReviewLine: View {
    let review: HomeReview
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: "checklist")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(PastelColor.pastelInk.color)
                    .frame(width: 40, height: 40)
                    .background(PastelColor.pastel("butter").color, in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(review.title)
                        .font(.body.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                    Text(review.caption)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(PastelColor.muted.color)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(PastelColor.muted.color)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .frame(minHeight: 64)
            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Открыть список")
    }
}

/// The list of «Проверить» (#657): the records by day as in «Записи»; a leading swipe «Ок» — full too — takes the row
/// off, a tap opens the record card (#653) over Home, the trailing swipe deletes with «Вернуть». Everything goes into
/// the copy and the queue, without a connection too. Emptied — «Всё проверено»; the card of Home is gone by then.
struct HomeReviewScreen: View {
    let review: HomeReview
    /// Without it (the screenshots) a tap and the menu do nothing.
    var records: RecordsList?
    var confirm: ((String) async -> Void)?

    var body: some View {
        List {
            if !review.isEmpty {
                Section {
                    Text(HomeReview.hint)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(PastelColor.muted.color)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
                }
            }
            ForEach(review.days) { day in
                Section {
                    ForEach(day.rows) { row in
                        HomeReviewRow(row: row, records: records, confirm: confirm)
                    }
                } header: {
                    Text(verbatim: day.title)
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(PastelColor.muted.color)
                        .textCase(nil)
                        .accessibilityAddTraits(.isHeader)
                }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(.compact)
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .overlay {
            if review.isEmpty {
                ContentUnavailableView(
                    HomeReview.doneTitle, systemImage: "checkmark.circle", description: Text(HomeReview.doneText)
                )
            }
        }
        .animation(.snappy, value: review)
        .navigationTitle(HomeReview.title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// A row of «Проверить»: the row of «Записи» with «Ок» in front.
private struct HomeReviewRow: View {
    let row: RecordRow
    let records: RecordsList?
    let confirm: ((String) async -> Void)?

    var body: some View {
        Button {
            records?.openCard(for: row.id, place: .home)
        } label: {
            RecordLineView(line: row.line)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Изменить запись")
        .accessibilityAction(named: "Ок") { ok() }
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            Button(action: ok) {
                Label("Ок", systemImage: "checkmark")
            }
            .tint(.green)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            if let records {
                Button(role: .destructive) {
                    Task { await records.delete(row.id) }
                } label: {
                    Label("Удалить", systemImage: "trash")
                }
                .tint(.red)
            }
        }
        .contextMenu {
            Button(action: ok) {
                Label("Ок", systemImage: "checkmark")
            }
            if let records {
                RecordRowMenu(list: records, id: row.id, place: .home)
            }
        }
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
        .listRowSeparator(.hidden)
        .listRowBackground(PastelColor.card.color)
    }

    private func ok() {
        guard let confirm else { return }
        Task { await confirm(row.id) }
    }
}
