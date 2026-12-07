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

/// The list of «Проверить» (#657): the records by day as in «Записи»; «✓» at the row's end or a leading swipe «Ок» —
/// full too — takes the row off with «Проверено · Отменить» on the bar, a tap opens the record card (#653) over Home, the trailing swipe deletes with «Вернуть». Everything goes into
/// the copy and the queue, without a connection too. Emptied — «Всё проверено»; the card of Home is gone by then.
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
            if !review.isEmpty {
                Section {
                    Text(HomeReview.hint)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(PastelColor.muted.color)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
                }
            }
            if review.hasGuessedAccounts, let openSettings {
                Section {
                    UnlinkedCardsNote(cards: unlinkedCards, link: openSettings)
                }
                .listRowBackground(PastelColor.pastel("butter").color)
            }
            if let confirm, !review.merchants.isEmpty {
                Section {
                    ForEach(review.merchants) { group in
                        HomeReviewMerchantRow(group: group, busy: confirmingAll) {
                            confirmingAll = true
                            Task {
                                for id in group.ids { await confirm(id) }
                                confirmingAll = false
                            }
                        }
                        // «Категория для всех» (roadmap №3): pushed, as the card's choice — no sheet over the screen
                        if let records, let first = group.ids.first {
                            NavigationLink {
                                HomeReviewCategoryForAll(
                                    group: group, categories: records.categoryChoices(for: first)
                                ) { categoryId, remember in
                                    await records.chooseCategoryForAll(
                                        categoryId, ids: group.ids, merchant: remember ? group.name : nil
                                    )
                                }
                            } label: {
                                Text("Другая категория для всех \(group.ids.count)")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(PastelColor.ink.color)
                            }
                            .disabled(confirmingAll)
                        }
                    }
                } header: {
                    Text("Одним касанием")
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(PastelColor.muted.color)
                        .textCase(nil)
                        .accessibilityAddTraits(.isHeader)
                }
                .listRowBackground(PastelColor.card.color)
            }
            ForEach(review.days) { day in
                Section {
                    ForEach(day.rows) { row in
                        HomeReviewRow(row: row, reason: review.reasons[row.id], records: records, confirm: confirm)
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
        .toolbar {
            if let confirm, review.count > 1 {
                ToolbarItem(placement: .topBarTrailing) {
                    // «Ок всё» (#715): one after another, as one swipe each would
                    Button(confirmingAll ? "Подтверждаю…" : "Ок всё") {
                        let ids = review.days.flatMap(\.rows).map(\.id)
                        confirmingAll = true
                        Task {
                            for id in ids { await confirm(id) }
                            confirmingAll = false
                        }
                    }
                    .fontWeight(.bold)
                    .disabled(confirmingAll)
                }
            }
        }
    }
}

/// Batch review (roadmap №3): a merchant met two times and more — «Korzinka · 4 записи · Продукты» with «Ок все»,
/// one tap for all its rows; «Проверено 4 · Отменить» brings them back.
private struct HomeReviewMerchantRow: View {
    let group: HomeReview.MerchantGroup
    let busy: Bool
    let confirm: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(group.name)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(PastelColor.ink.color)
                    .lineLimit(1)
                Text(group.caption)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button("Ок все", action: confirm)
                .buttonStyle(.pastelSecondary)
                .disabled(busy)
                .accessibilityLabel("Ок все \(group.ids.count) — \(group.name)")
        }
        .frame(minHeight: 56)
        .accessibilityElement(children: .contain)
    }
}

/// «Другая категория для всех» (roadmap №3): the categories of the type; a tap moves every record of the merchant there,
/// «?» goes too, and — on by default — the rule «магазин → категория» keeps the next payments there (roadmap №4).
private struct HomeReviewCategoryForAll: View {
    let group: HomeReview.MerchantGroup
    let categories: [CopyCategory]
    let choose: (String, Bool) async -> Void

    @State private var remember = true
    @State private var busy = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            Section {
                Toggle("Запомнить для «\(group.name)»", isOn: $remember)
                    .frame(minHeight: 44)
            } footer: {
                Text("Новые оплаты этого магазина сразу попадут в выбранную категорию.")
            }
            Section {
                ForEach(CategoryTree.rows(categories)) { row in
                    Button {
                        busy = true
                        Task {
                            await choose(row.id, remember)
                            busy = false
                            dismiss()
                        }
                    } label: {
                        HStack(spacing: 12) {
                            Circle()
                                .fill(PastelColor.pastel(row.category.color).color)
                                .frame(width: row.isChild ? 22 : 28, height: row.isChild ? 22 : 28)
                                .padding(.leading, row.isChild ? 24 : 0)
                                .accessibilityHidden(true)
                            Text(row.category.name)
                                .foregroundStyle(PastelColor.ink.color)
                            Spacer()
                        }
                        .frame(minHeight: 44)
                    }
                    .disabled(busy)
                    .accessibilityLabel(row.parentName.map { "\($0), \(row.category.name)" } ?? row.category.name)
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle("\(group.name): категория")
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
                records?.openCard(for: row.id, place: .home)
            } label: {
                VStack(alignment: .leading, spacing: 0) {
                    RecordLineView(line: row.line)
                    if let reason {
                        // Why it is here (#715), under the row, in the words of the cause
                        Text(reason.text)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(reason.isQuestion ? Color.orange : PastelColor.muted.color)
                            .padding(.leading, 52)
                            .padding(.bottom, 10)
                            .padding(.top, -4)
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityHint("Изменить запись")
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
