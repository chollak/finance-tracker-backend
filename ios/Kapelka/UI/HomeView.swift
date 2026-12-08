import SwiftUI

/// The tab «Главная» (#482, #815: one screen — one question, «сколько у меня и что требует внимания»): the balance card
/// with the month's plan, the month's tiles, «Нужно внимание» and the five newest records — all from the copy on the
/// phone, so it shows without a connection too. The recap, the forecast and the goals are in «Обзор».
/// The field «Записать…» is over the tab bar, on every tab (#655, `CaptureAccessory`).
struct HomeView: View {
    let model: AppModel
    /// The summary of Home, shared with «Обзор» (#814): one per app, made by the root.
    let home: HomeModel
    let openSettings: () -> Void
    /// «Все» and a record: the tab «Записи».
    let openRecords: () -> Void
    /// The queue's line: the capture sheet, where the queue is.
    let openCapture: () -> Void
    /// The month's tiles: «Обзор» of their kind (#656).
    var openAnalytics: ((Record.Kind) -> Void)?

    /// «Сверить остаток» from the balance card (#670), made with the tab; `nil` without the client.
    @State private var balanceChecks: BalanceChecks? = nil

    var body: some View {
        HomeScreen(
            state: home.state,
            refresh: { await home.refresh() },
            openSettings: openSettings,
            openRecords: openRecords,
            openCapture: openCapture,
            records: model.records,
            openAnalytics: openAnalytics,
            confirmReview: { id in await home.confirmReview(id, by: model.records.confirmReview) },
            balanceChecks: balanceChecks,
            unlinkedCards: model.cards.filter { $0.isUnlinked }.map(\.card),
            setPlan: { minor in await model.setMonthPlan(minor)?.message }
        )
        .sheet(item: model.records.cardBinding(.home)) { RecordCardSheet(card: $0) }
        .onAppear {
            if balanceChecks == nil {
                balanceChecks = model.balanceAdjuster().map(BalanceChecks.init)
            }
            model.records.reviewUndone = { [home] in await home.reload() }
        }
        .recordsNoticeBar(model.records)
        .task { await home.watch() }
        .task(id: model.queueState) { await home.queueChanged(model.queueState) }
    }
}

/// Home as it is drawn, from its state alone: the screenshots of the boards take it without the app's services.
struct HomeScreen: View {
    let state: HomeModel.State
    let refresh: () async -> Void
    let openSettings: () -> Void
    let openRecords: () -> Void
    let openCapture: () -> Void
    /// A tap on a record opens its card (#653); none in the screenshots — then it opens «Записи».
    var records: RecordsList?
    /// The month's tiles open «Обзор» (#656); none in the screenshots.
    var openAnalytics: ((Record.Kind) -> Void)?
    /// «Ок» of «Проверить» (#657).
    var confirmReview: ((String) async -> Void)?
    /// «Сверить остаток» from the balance card (#670); none in the screenshots of the boards of Home.
    var balanceChecks: BalanceChecks?
    /// Wallet cards with no account (#715): named over «Проверить».
    var unlinkedCards: [String] = []
    /// «План месяца» (roadmap №7): saved on the server, the answer is the problem to show; none in the screenshots.
    var setPlan: ((Int?) async -> String?)?

    @State private var showsReview = false
    @State private var showsPlan = false
    @State private var checking: BalanceCorrection?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        NavigationStack {
            ScrollView {
                content
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                    // A new record, a check or the copy loaded: the numbers roll, the bars grow and the cards come
                    // and go smoothly instead of jumping (#825); with «Уменьшение движения» — at once
                    .animation(reduceMotion ? nil : HomeMotion.change, value: state)
            }
            .background(PastelColor.background.color.ignoresSafeArea())
            .refreshable { await refresh() }
            .navigationTitle("Главная")
            .navigationBarTitleDisplayMode(.inline)
            .sheet(item: $checking) { correction in
                BalanceCorrectionSheet(correction: correction) { adjustment in
                    balanceChecks?.saved(adjustment, for: correction.target.id)
                }
            }
            .sensoryFeedback(.success, trigger: balanceChecks?.savedCount ?? 0)
            .sensoryFeedback(.warning, trigger: balanceChecks?.warningCount ?? 0)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    SettingsButton(action: openSettings)
                }
            }
        }
    }

    @ViewBuilder private var content: some View {
        switch state {
        case .loading:
            HomeSkeleton()
                .transition(.opacity)
        case .noCopy:
            HomeNote(text: "Загружаю ваши счета и записи. Нужна связь с сервером — потяните вниз, чтобы попробовать ещё раз.")
        case let .ready(summary):
            VStack(alignment: .leading, spacing: 12) {
                HomeBalanceCard(card: summary.card, check: balanceChecks.map { checks in
                    { account in checking = checks.correction(for: account.target) }
                }, checks: balanceChecks, openPlan: setPlan == nil ? nil : { showsPlan = true })
                HomeTiles(income: summary.income, expense: summary.expense, note: summary.monthNote, open: openAnalytics)
                if HomeAttentionCard.shows(review: summary.review, queued: summary.queued, soon: summary.soon) {
                    HomeAttentionCard(
                        review: summary.review, queued: summary.queued, soon: summary.soon,
                        openReview: { showsReview = true }, openQueue: openCapture
                    )
                    .transition(.opacity.combined(with: .scale(scale: 0.98, anchor: .top)))
                }
                HomeRecent(days: summary.days, openRecords: openRecords, records: records)
            }
            .sheet(isPresented: $showsPlan) {
                if let setPlan {
                    MonthPlanSheet(
                        currentMinor: summary.planMinor, suggestionMinor: summary.planSuggestionMinor, save: setPlan
                    )
                }
            }
            // Here, not on the card: the list stays open with «Всё проверено» after the last «Ок»
            .navigationDestination(isPresented: $showsReview) {
                HomeReviewScreen(
                    review: summary.review, records: records, confirm: confirmReview, unlinkedCards: unlinkedCards,
                    openSettings: confirmReview == nil ? nil : openSettings
                )
            }
        }
    }
}

/// How Home moves when its data changes (#825): one soft curve for the numbers, the bars and the cards.
enum HomeMotion {
    static let change: Animation = .smooth(duration: 0.35)
}

/// A plain card of text: Home before the copy, and an empty list.
struct HomeNote: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.subheadline.weight(.medium))
            .foregroundStyle(PastelColor.muted.color)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
}

/// Income in mint, expenses in peach, side by side; with large type one under the other.
struct HomeTiles: View {
    let income: HomeSummary.Tile
    let expense: HomeSummary.Tile
    let note: String?
    /// A tile opens «Обзор» of its kind (#656).
    var open: ((Record.Kind) -> Void)?

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
            layout {
                tile(income, kind: .income, background: .pastel("mint"), ink: .mintInk)
                tile(expense, kind: .expense, background: .pastel("peach"), ink: .peachInk)
            }
            if let note {
                Text(note)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
                    .padding(.horizontal, 4)
            }
        }
    }

    @ViewBuilder
    private func tile(_ tile: HomeSummary.Tile, kind: Record.Kind, background: PastelColor, ink: PastelColor) -> some View {
        if let open {
            Button { open(kind) } label: { tileFace(tile, background: background, ink: ink) }
                .buttonStyle(.pressable)
                .accessibilityHint("Открыть обзор")
        } else {
            tileFace(tile, background: background, ink: ink)
        }
    }

    private func tileFace(_ tile: HomeSummary.Tile, background: PastelColor, ink: PastelColor) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(tile.label)
                .font(.footnote.weight(.bold))
            Text(tile.value)
                .font(.title3.weight(.heavy).monospacedDigit())
                .contentTransition(.numericText())
                .lineLimit(1)
                .minimumScaleFactor(0.6)
        }
        .foregroundStyle(ink.color)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(background.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}
