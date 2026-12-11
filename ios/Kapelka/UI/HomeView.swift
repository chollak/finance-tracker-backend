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
    /// «Сверить с банком» of «Нужно внимание» (#938); `nil` without the server's statements.
    var openStatement: (() -> Void)?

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
            openStatement: openStatement,
            statementReviewed: { [cards = model.services.statementCards] in cards.lastReview },
            setPlan: { minor in await model.setMonthPlan(minor)?.message },
            // The demo of the UI tests asks nothing: a system alert would stand over the screens (#843)
            notices: UITestingDemo.isActive ? nil : .system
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
    /// «Сверить с банком» (#938): the statement flow; none in the screenshots.
    var openStatement: (() -> Void)?
    /// When a statement was last checked (#897); read each time Home is drawn.
    var statementReviewed: () -> Date? = { nil }
    /// «План месяца» (roadmap №7): saved on the server, the answer is the problem to show; none in the screenshots.
    var setPlan: ((Int?) async -> String?)?
    /// «Включить уведомления» (#939); none in the screenshots and the UI tests.
    var notices: HomeNotices?

    @State private var showsReview = false
    /// iOS has not asked about notifications yet: read when Home appears.
    @State private var noticesUndetermined = false
    @State private var showsPlan = false
    @State private var checking: BalanceCorrection?

    var body: some View {
        NavigationStack {
            TabScroll {
                content
                    // A new record, a check or the copy loaded: the numbers roll, the bars grow and the cards come
                    // and go smoothly instead of jumping (#825); with «Уменьшение движения» — at once
                    .motion(HomeMotion.change, value: state)
            }
            .refreshable { await refresh() }
            .task { if let notices { noticesUndetermined = await notices.notDetermined() } }
            .tabFrame("Главная", openSettings: openSettings)
            .sheet(item: $checking) { correction in
                BalanceCorrectionSheet(correction: correction) { adjustment in
                    balanceChecks?.saved(adjustment, for: correction.target.id)
                }
            }
            .sensoryFeedback(.success, trigger: balanceChecks?.savedCount ?? 0)
            .sensoryFeedback(.warning, trigger: balanceChecks?.warningCount ?? 0)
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
            VStack(alignment: .leading, spacing: PastelSpace.section) {
                VStack(alignment: .leading, spacing: PastelSpace.s) {
                    HomeBalanceCard(card: summary.card, check: balanceChecks.map { checks in
                        { account in checking = checks.correction(for: account.target) }
                    }, checks: balanceChecks, openPlan: setPlan == nil ? nil : { showsPlan = true })
                    HomeTiles(income: summary.income, expense: summary.expense, note: summary.monthNote, open: openAnalytics)
                }
                let hasRecords = !summary.days.isEmpty
                let statement: (() -> Void)? = openStatement.flatMap { open -> (() -> Void)? in
                    HomeAttentionCard.statementDue(
                        lastReview: statementReviewed(), hasRecords: hasRecords, now: Date()
                    ) ? open : nil
                }
                let openingLine = opening(summary.card, hasRecords: hasRecords)
                let noticesLine = enableNotices(hasRecords: hasRecords)
                if HomeAttentionCard.shows(
                    review: summary.review, queued: summary.queued, soon: summary.soon, statementDue: statement != nil,
                    opening: openingLine != nil, notices: noticesLine != nil
                ) {
                    HomeAttentionCard(
                        review: summary.review, queued: summary.queued, soon: summary.soon,
                        openReview: { showsReview = true }, openQueue: openCapture, openStatement: statement,
                        opening: openingLine, enableNotices: noticesLine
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

extension HomeScreen {
    /// «Сколько сейчас на счёте?» (#939): the check of the balance card, offered before anything is written.
    fileprivate func opening(_ card: HomeSummary.Card, hasRecords: Bool) -> HomeAttentionCard.Opening? {
        guard let balanceChecks,
              let account = HomeAttentionCard.openingAccount(
                  card: card, hasRecords: hasRecords, checked: { balanceChecks.adjusted[$0] != nil }
              ) else { return nil }
        return HomeAttentionCard.Opening(account: account.label) {
            checking = balanceChecks.correction(for: account.target)
        }
    }

    /// «Включить уведомления» (#939): iOS asks once; the line goes whatever the answer.
    fileprivate func enableNotices(hasRecords: Bool) -> (() -> Void)? {
        guard let notices, HomeAttentionCard.asksNotices(notDetermined: noticesUndetermined, hasRecords: hasRecords)
        else { return nil }
        return {
            noticesUndetermined = false
            Task { await notices.ask() }
        }
    }
}

/// Kapelka's notifications for Home (#939): whether iOS has asked, and the question.
struct HomeNotices {
    let notDetermined: @Sendable () async -> Bool
    let ask: @Sendable () async -> Void

    static let system = HomeNotices(notDetermined: SystemNotices.notDetermined, ask: SystemNotices.askOnce)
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
                // White, as every card under the hero (#893): one dark spot on Home, the colour only in the sum
                tile(income, kind: .income, ink: .income)
                tile(expense, kind: .expense, ink: .ink)
            }
            if let note {
                SectionNote(note)
            }
        }
    }

    @ViewBuilder
    private func tile(_ tile: HomeSummary.Tile, kind: Record.Kind, ink: PastelColor) -> some View {
        if let open {
            Button { open(kind) } label: { tileFace(tile, ink: ink) }
                .buttonStyle(.pressable)
                .accessibilityHint("Открыть обзор")
        } else {
            tileFace(tile, ink: ink)
        }
    }

    private func tileFace(_ tile: HomeSummary.Tile, ink: PastelColor) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(tile.label)
                .font(PastelText.caption)
                .foregroundStyle(PastelColor.muted.color)
            Text(tile.value)
                .font(.title3.weight(.heavy).monospacedDigit())
                .foregroundStyle(ink.color)
                .contentTransition(.numericText())
                .lineLimit(1)
                .minimumScaleFactor(0.6)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(PastelSpace.m)
        .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: PastelRadius.card, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}
