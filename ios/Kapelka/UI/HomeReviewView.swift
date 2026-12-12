import SwiftUI

/// The list of «Проверить» (#657, #920: only records under «!»; #940: one way to say «верно»): the records by day as in
/// «Записи», each with why it is here; «✓» at the row's end or a leading swipe «Ок» takes the row off with «Проверено ·
/// Отменить» on the bar, a tap opens the record card at its category — the usual fix — over Home, the trailing swipe
/// deletes with «Вернуть». At the bottom one «Всё верно (N)» for the rest. Everything goes into the copy and the queue,
/// without a connection too. Emptied — «Всё проверено»; the card of Home is gone by then.
struct HomeReviewScreen: View {
    let review: HomeReview
    /// Without it (the screenshots) a tap and the menu do nothing.
    var records: RecordsList?
    var confirm: ((String) async -> Void)?
    /// Wallet cards with no account on this phone (#715): their payments come with «!» until linked.
    var unlinkedCards: [String] = []
    /// «Связать»: the settings, where «Карты → счета» are.
    var openSettings: (() -> Void)?

    @State private var confirmingAll = false

    var body: some View {
        List {
            if review.hasPayments, !unlinkedCards.isEmpty, let openSettings {
                Section {
                    UnlinkedCardsNote(cards: unlinkedCards, link: openSettings)
                }
                .listRowBackground(PastelColor.pastel("butter").color)
            }
            if let shared = review.sharedReason {
                // One reason for all (#968): said once here, not under every row
                Section {
                    Label(shared.text, systemImage: "exclamationmark.circle")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(PastelColor.muted.color)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
                }
            }
            ForEach(review.days) { day in
                Section {
                    ForEach(day.rows) { row in
                        HomeReviewRow(
                            row: row, reason: review.sharedReason == nil ? review.reasons[row.id] : nil,
                            records: records, confirm: confirm
                        )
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
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let confirm, !review.isEmpty {
                // «Всё верно» (#940): one button for the rest, instead of «Ок всё» up top and «Ок все» per merchant
                Button(confirmingAll ? "Подтверждаю…" : "Всё верно (\(review.count))") {
                    let ids = review.days.flatMap(\.rows).map(\.id)
                    confirmingAll = true
                    Task {
                        for id in ids { await confirm(id) }
                        confirmingAll = false
                    }
                }
                .buttonStyle(.pastelPrimary)
                .disabled(confirmingAll)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(PastelColor.background.color.ignoresSafeArea())
            }
        }
        .motion(.snappy, value: review)
        .navigationTitle(HomeReview.title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Over the list when a payment's account was guessed (#715): why, and the way out — link the card once.
private struct UnlinkedCardsNote: View {
    let cards: [String]
    let link: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.subheadline.weight(.bold))
                .foregroundStyle(PastelColor.pastelInk.color)
            Text("Оплаты по ней идут на счёт по умолчанию с «!». Выберите счёт для карты — и новые оплаты перестанут сюда попадать.")
                .font(.footnote.weight(.medium))
                .foregroundStyle(PastelColor.pastelInk.color)
            Button("Связать карту со счётом", action: link)
                .font(.subheadline.weight(.bold))
                .foregroundStyle(PastelColor.onPrimary.color)
                .padding(.horizontal, 16)
                .frame(minHeight: 44)
                .background(PastelColor.primary.color, in: Capsule())
                .buttonStyle(.plain)
        }
        .padding(.vertical, 8)
    }

    private var title: String {
        switch cards.count {
        case 0: "Карта не связана со счётом"
        case 1: "Карта «\(cards[0])» не связана со счётом"
        default: "Карты \(cards.map { "«\($0)»" }.joined(separator: ", ")) не связаны со счётом"
        }
    }
}

/// A row of «Проверить»: the row of «Записи» with «Ок» in front.
private struct HomeReviewRow: View {
    let row: RecordRow
    var reason: HomeReview.Reason?
    let records: RecordsList?
    let confirm: ((String) async -> Void)?

    var body: some View {
        HStack(spacing: 8) {
            Button {
                // The usual fix is the category (#940): the card opens there, the rest a step back
                records?.openCard(for: row.id, place: .home, step: .category)
            } label: {
                VStack(alignment: .leading, spacing: 0) {
                    RecordLineView(line: row.line)
                    if let reason {
                        // Why it is here (#715), under the row, in the words of the cause
                        Text(reason.text)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Color.orange)
                            .padding(.leading, 52)
                            .padding(.bottom, 10)
                            .padding(.top, -4)
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityHint("Выбрать категорию")
            .accessibilityAction(named: "Ок") { ok() }
            if confirm != nil {
                // «Ок» in one tap (UI/UX audit 2026-12): the swipe alone took three and was found by few
                Button(action: ok) {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                        .frame(width: 44, height: 44)
                        .background(PastelColor.track.color, in: Circle())
                        .contentShape(Circle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Ок")
                .accessibilityHint("Запись верна, убрать из списка")
            }
        }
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
