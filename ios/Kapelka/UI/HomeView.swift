import SwiftUI

/// The tab «Главная» (#482) after the board «Главная» of the Mini App: the balance card, the month's tiles, what waits in
/// the queue and the newest records — all from the copy on the phone, so it shows without a connection too.
/// The field «Записать…» is over the tab bar, on every tab (#655, `CaptureAccessory`).
struct HomeView: View {
    let model: AppModel
    let openSettings: () -> Void
    /// «Все» and a record: the tab «Записи».
    let openRecords: () -> Void
    /// The queue's line: the capture sheet, where the queue is.
    let openCapture: () -> Void
    /// The month's tiles: «Аналитика» of their kind (#656).
    var openAnalytics: ((Record.Kind) -> Void)?
    /// «Сверка по выписке» (#628).
    var openStatement: (() -> Void)?

    /// Made once, when the tab first shows (#658): a new view value — the root drawn again — makes no new model.
    @State private var home: HomeModel? = nil
    /// «Сверить остаток» from the balance card (#670), made with the tab; `nil` without the client.
    @State private var balanceChecks: BalanceChecks? = nil
    /// «Цели» (roadmap №10): the server's goals with the copy's balances.
    @State private var goals: GoalsModel? = nil

    var body: some View {
        HomeScreen(
            state: home?.state ?? .loading,
            refresh: {
                await homeModel().refresh()
                await goals?.load()
            },
            openSettings: openSettings,
            openRecords: openRecords,
            openCapture: openCapture,
            openStatement: openStatement,
            records: model.records,
            openAnalytics: openAnalytics,
            confirmReview: { id in await homeModel().confirmReview(id, by: model.records.confirmReview) },
            balanceChecks: balanceChecks,
            unlinkedCards: model.cards.filter { $0.isUnlinked }.map(\.card),
            setPlan: { minor in await model.setMonthPlan(minor)?.message },
            goals: model.auth.isSignedIn ? goals : nil
        )
        .sheet(item: model.records.cardBinding(.home)) { RecordCardSheet(card: $0) }
        .onAppear {
            if balanceChecks == nil {
                balanceChecks = model.balanceAdjuster().map(BalanceChecks.init)
            }
            if goals == nil {
                goals = GoalsModel(service: .live(model.services.accounts)) { await model.copyAccountRows() }
            }
            model.records.reviewUndone = { await homeModel().reload() }
        }
        .recordsNoticeBar(model.records)
        .task { await homeModel().watch() }
        .task(id: model.auth.isSignedIn) {
            if model.auth.isSignedIn { await goals?.load() }
        }
        .task(id: model.queueState) { await homeModel().queueChanged(model.queueState) }
    }

    private func homeModel() -> HomeModel {
        if let home { return home }
        let made = HomeModel(
            copy: model.services.copy, memory: model.services.balanceCheck, review: model.services.reviewSeen,
            reminders: SystemRegularReminders(), regularChoices: StoredRegularChoices.shared
        )
        home = made
        return made
    }
}

/// Home as it is drawn, from its state alone: the screenshots of the boards take it without the app's services.
struct HomeScreen: View {
    let state: HomeModel.State
    let refresh: () async -> Void
    let openSettings: () -> Void
    let openRecords: () -> Void
    let openCapture: () -> Void
    /// «Сверка по выписке» (#628): over the tabs; none in the screenshots of the boards of Home.
    var openStatement: (() -> Void)?
    /// A tap on a record opens its card (#653); none in the screenshots — then it opens «Записи».
    var records: RecordsList?
    /// The month's tiles open «Аналитика» (#656); none in the screenshots.
    var openAnalytics: ((Record.Kind) -> Void)?
    /// «Ок» of «Проверить» (#657).
    var confirmReview: ((String) async -> Void)?
    /// «Сверить остаток» from the balance card (#670); none in the screenshots of the boards of Home.
    var balanceChecks: BalanceChecks?
    /// Wallet cards with no account (#715): named over «Проверить».
    var unlinkedCards: [String] = []
    /// «План месяца» (roadmap №7): saved on the server, the answer is the problem to show; none in the screenshots.
    var setPlan: ((Int?) async -> String?)?
    /// «Цели» (roadmap №10); none in the screenshots and before the sign-in.
    var goals: GoalsModel?

    @State private var showsReview = false
    @State private var showsGoals = false
    @State private var showsPlan = false
    @State private var checking: BalanceCorrection?

    var body: some View {
        NavigationStack {
            ScrollView {
                content
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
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
                if let openStatement {
                    ToolbarItem(placement: .topBarLeading) {
                        // The icon (Shukur 2026-12-07: «думаю иконку»); the word «Сверка» is for VoiceOver and long press
                        Button(action: openStatement) {
                            Label("Сверка", systemImage: "doc.text.magnifyingglass")
                                .labelStyle(.iconOnly)
                        }
                        .accessibilityLabel("Сверка по выписке")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    SettingsButton(action: openSettings)
                }
            }
        }
    }

    @ViewBuilder private var content: some View {
        switch state {
        case .loading:
            HomeNote(text: "Считаю остатки…")
        case .noCopy:
            HomeNote(text: "Загружаю ваши счета и записи. Нужна связь с сервером — потяните вниз, чтобы попробовать ещё раз.")
        case let .ready(summary):
            VStack(alignment: .leading, spacing: 12) {
                HomeBalanceCard(card: summary.card, check: balanceChecks.map { checks in
                    { account in checking = checks.correction(for: account.target) }
                }, checks: balanceChecks, openPlan: setPlan == nil ? nil : { showsPlan = true })
                HomeTiles(income: summary.income, expense: summary.expense, note: summary.monthNote, open: openAnalytics)
                if !summary.review.isEmpty {
                    HomeReviewLine(review: summary.review) { showsReview = true }
                }
                if let queued = summary.queued {
                    HomeQueueLine(text: queued, action: openCapture)
                }
                if !summary.soon.isEmpty {
                    HomeSoonCard(soon: summary.soon)
                }
                if let recap = summary.recap {
                    HomeRecapCard(recap: recap, open: openAnalytics.map { open in { open(.expense) } })
                }
                if let forecast = summary.forecast {
                    HomeForecastCard(forecast: forecast)
                }
                if let goals, goals.loaded, goals.problem == nil || !goals.goals.isEmpty {
                    HomeGoalsCard(lines: goals.lines) { showsGoals = true }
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
            .navigationDestination(isPresented: $showsGoals) {
                if let goals {
                    GoalsScreen(model: goals)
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
    /// A tile opens «Аналитика» of its kind (#656).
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
                .buttonStyle(.plain)
                .accessibilityHint("Открыть аналитику")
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

/// What waits in the queue: phrases and payments whose amount the server has not given yet — not in the sums above.
struct HomeQueueLine: View {
    let text: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: "clock")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(PastelColor.ink.color)
                    .frame(width: 40, height: 40)
                    .background(PastelColor.track.color, in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(text)
                        .font(.body.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                    Text("Суммы появятся, когда сервер разберёт записи")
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
        .accessibilityHint("Открыть запись")
    }
}

/// «Скоро» (roadmap №2): the regular payments expected in the next days — the name, when and the usual amount.
struct HomeSoonCard: View {
    let soon: [RegularSoon]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Скоро")
                .font(.headline.weight(.bold))
                .foregroundStyle(PastelColor.ink.color)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 4)
            VStack(spacing: 0) {
                ForEach(soon) { payment in
                    HStack(spacing: 12) {
                        Text(payment.letter)
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(PastelColor.pastelInk.color)
                            .frame(width: 40, height: 40)
                            .background(PastelColor.pastel(payment.color).color, in: Circle())
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(payment.name)
                                .font(.body.weight(.semibold))
                                .foregroundStyle(PastelColor.ink.color)
                                .lineLimit(1)
                            Text(payment.when)
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(PastelColor.muted.color)
                        }
                        Spacer(minLength: 8)
                        Text(payment.amount)
                            .font(.subheadline.weight(.heavy).monospacedDigit())
                            .foregroundStyle(PastelColor.ink.color)
                            .lineLimit(1)
                            .minimumScaleFactor(0.6)
                    }
                    .frame(minHeight: 56)
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 4)
            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        }
    }
}

/// The balance at the month's end (roadmap №8): one line and how it is counted.
struct HomeForecastCard: View {
    let forecast: MonthForecast

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "chart.line.downtrend.xyaxis")
                .font(.body.weight(.semibold))
                .foregroundStyle(PastelColor.ink.color)
                .frame(width: 40, height: 40)
                .background(PastelColor.track.color, in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(forecast.title)
                    .font(.body.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .monospacedDigit()
                Text(forecast.detail)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// «Итоги ноября» (roadmap №5): the month before in three lines — spent, against the one before, the top categories.
struct HomeRecapCard: View {
    let recap: MonthRecap
    var open: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(recap.title)
                .font(.headline.weight(.bold))
                .foregroundStyle(PastelColor.pastelInk.color)
                .accessibilityAddTraits(.isHeader)
            Text(recap.spent)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(PastelColor.pastelInk.color)
            ForEach(recap.top, id: \.self) { line in
                Text(line)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.pastelInk.color)
                    .monospacedDigit()
            }
            if let open {
                Button("Открыть аналитику", action: open)
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(PastelColor.pastelInk.color)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 44)
                    .background(PastelColor.card.color.opacity(0.6), in: Capsule())
                    .buttonStyle(.plain)
                    .padding(.top, 4)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(PastelColor.pastel("sky").color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
}
