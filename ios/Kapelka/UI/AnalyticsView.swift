import SwiftUI

/// What Home's tiles ask of the tab «Обзор» (#656): this kind, the current month. A new id each tap.
struct AnalyticsRequest: Equatable, Sendable {
    let id = UUID()
    let kind: Record.Kind
}

/// The tab «Обзор» (#656, #814, #933; «Аналитика» before): the period on top, stepped or chosen; what came in, what
/// went out and what is left; the periods side by side; where the money went and where it came from — a row opens
/// its operations; the bars of the expenses by day; and «Дальше»: the forecast, the goals, the regular payments and
/// «Спросить Kapelka». All but the goals and the answers from the copy on the phone, so it shows without a connection
/// too.
struct AnalyticsView: View {
    let model: AppModel
    /// Home's summary (#814): the forecast of «Дальше». The same model as Home's, made by the root.
    let home: HomeModel
    /// «Цели» of «Дальше», the same model as Home's.
    let goals: GoalsModel
    /// The tiles of Home: the kind they asked for, the current month.
    let request: AnalyticsRequest?
    let openSettings: () -> Void
    /// «Записать трату» of an empty period: the capture sheet with the keyboard.
    let openCapture: () -> Void

    /// Made once, when the tab first shows: a new view value — the root drawn again — makes no new model.
    @State private var analytics: AnalyticsModel?
    @State private var path: [AnalyticsRoute] = []
    /// The tile's request already opened: `.task` runs again each time the tab shows, and the same request reset the
    /// period chosen since to the month (UI/UX audit 2026-12: «Год» was not kept).
    @State private var opened: UUID?

    var body: some View {
        let analytics = analytics
        AnalyticsScreen(
            state: analytics?.state ?? .loading,
            span: analytics?.span ?? .month,
            path: $path,
            actions: AnalyticsActions(
                span: { span in Task { await analyticsModel().show(span: span) } },
                select: { period in Task { await analyticsModel().show(period: period) } },
                step: { delta in Task { await analyticsModel().step(delta) } },
                refresh: {
                    await analyticsModel().refresh()
                    await goals.load()
                },
                category: { key, kind in await analyticsModel().category(key, kind: kind) },
                openSettings: openSettings,
                openCapture: openCapture,
                regular: { [copy = model.services.copy] in
                    await RegularPaymentsSource.read(copy, choices: StoredRegularChoices.shared.read())
                },
                ask: AskService.live(model.services.accounts, copy: model.services.copy)
            ),
            next: next,
            records: model.records
        )
        .sheet(item: model.records.cardBinding(.analytics)) { RecordCardSheet(card: $0) }
        .recordsNoticeBar(model.records)
        .task { await analyticsModel().watch() }
        // The recap and the forecast follow the copy here too: Home's own watch stops while its tab is away
        .task { await home.watch() }
        .task { await goals.load() }
        .task(id: model.queueState) {
            await analyticsModel().reload()
            await home.queueChanged(model.queueState)
        }
        .task(id: request?.id) {
            guard let request, request.id != opened else { return }
            opened = request.id
            path = []
            await analyticsModel().open()
        }
    }

    /// The recap and the forecast of Home's summary, with the goals.
    private var next: AnalyticsNext {
        guard case let .ready(summary) = home.state else { return AnalyticsNext(goals: goals) }
        return AnalyticsNext(recap: summary.recap, forecast: summary.forecast, goals: goals)
    }

    private func analyticsModel() -> AnalyticsModel {
        if let analytics { return analytics }
        let made = AnalyticsModel(copy: model.services.copy)
        analytics = made
        return made
    }
}

/// A category opened from the rows.
struct AnalyticsRoute: Hashable {
    let key: String
    let kind: Record.Kind
}

/// What the screen asks of its model.
struct AnalyticsActions {
    var span: (AnalyticsSpan) -> Void = { _ in }
    /// A column of «По месяцам» (#933).
    var select: (AnalyticsPeriod) -> Void = { _ in }
    var step: (Int) -> Void = { _ in }
    var refresh: () async -> Void = {}
    var category: (String, Record.Kind) async -> AnalyticsCategoryPage? = { _, _ in nil }
    var openSettings: () -> Void = {}
    var openCapture: () -> Void = {}
    /// «Регулярные платежи» (#719) of «Дальше».
    var regular: (() async -> [RegularPayment])?
    /// «Спросить Kapelka» (roadmap №9) of «Дальше».
    var ask: AskService?
}

/// The tab as it is drawn, from its state alone: the screenshots of the boards take it without the app's services.
struct AnalyticsScreen: View {
    let state: AnalyticsModel.State
    let span: AnalyticsSpan
    @Binding var path: [AnalyticsRoute]
    var actions = AnalyticsActions()
    /// «Дальше» under the chart (#814).
    var next = AnalyticsNext()
    /// A tap on an operation opens its card; none in the screenshots.
    var records: RecordsList?

    var body: some View {
        NavigationStack(path: $path) {
            TabScroll {
                VStack(alignment: .leading, spacing: PastelSpace.s) {
                    AnalyticsPeriodPill(stepper: stepper, span: span, actions: actions)
                        .sensoryFeedback(.selection, trigger: span)
                    top
                }
                sections
                AnalyticsNextSection(next: next, actions: actions, records: records)
            }
            .refreshable { await actions.refresh() }
            .tabFrame("Обзор", openSettings: actions.openSettings)
            .navigationDestination(for: AnalyticsRoute.self) { route in
                AnalyticsCategoryView(
                    key: route.key, state: state, load: { key in await actions.category(key, route.kind) }, records: records
                )
            }
        }
    }

    /// The period of the page; before it is counted — the span alone, with nothing to step to.
    private var stepper: AnalyticsPage.Stepper {
        if case let .ready(overview) = state { return overview.stepper }
        return AnalyticsPage.Stepper(title: span.title, canGoBack: false, canGoForward: false)
    }

    /// Under the period: what came in and went out, or why there is nothing yet.
    @ViewBuilder private var top: some View {
        switch state {
        case .loading:
            HomeNote(text: "Считаю…")
        case .noCopy:
            HomeNote(text: "Загружаю ваши записи. Нужна связь с сервером — потяните вниз, чтобы попробовать ещё раз.")
        case let .ready(overview):
            if let summary = overview.summary {
                AnalyticsSummaryCard(summary: summary)
                    .simultaneousGesture(swipe)
                    .accessibilityAction(named: "Предыдущий период") { actions.step(-1) }
                    .accessibilityAction(named: "Следующий период") { actions.step(1) }
            } else if let empty = overview.empty {
                ContentUnavailableView {
                    Label(empty.title, systemImage: "chart.bar.xaxis")
                } description: {
                    Text(empty.text)
                } actions: {
                    if let action = empty.action {
                        Button(action, action: actions.openCapture)
                            .buttonStyle(PrimaryButtonStyle())
                            .frame(maxWidth: 260)
                    }
                }
                .padding(.top, PastelSpace.xl)
            }
        }
    }

    /// The sections of a period: the periods side by side, the expenses and the income by category, the days.
    @ViewBuilder private var sections: some View {
        if case let .ready(overview) = state {
            if let history = overview.history {
                TabSection {
                    SectionHeader(history.title)
                } content: {
                    AnalyticsCard {
                        AnalyticsHistoryChart(history: history, select: actions.select)
                    }
                }
            }
            if case let .data(_, chart, _, rows, footnote) = overview.expenses.content {
                AnalyticsCategories(title: "На что ушло", kind: .expense, rows: rows, footnote: footnote)
                    // A new period folds the rows back to the first ones
                    .id(overview.period)
                if case let .data(_, _, _, incomeRows, incomeFootnote) = overview.income.content {
                    AnalyticsCategories(
                        title: "Откуда пришло", kind: .income, rows: incomeRows,
                        footnote: incomeFootnote == footnote ? "" : incomeFootnote
                    )
                    .id(overview.period)
                }
                TabSection {
                    SectionHeader("Траты \(chart.byMonth ? "по месяцам" : "по дням")")
                } content: {
                    AnalyticsCard {
                        AnalyticsBarChart(data: chart)
                            // A new period is a new chart: the finger's bar of the old one goes
                            .id(overview.period)
                    }
                }
            } else if case let .data(_, _, _, incomeRows, incomeFootnote) = overview.income.content {
                AnalyticsCategories(title: "Откуда пришло", kind: .income, rows: incomeRows, footnote: incomeFootnote)
                    .id(overview.period)
            }
        }
    }

    /// A swipe over the summary steps to the period before or after, as Apple Card's chart does.
    private var swipe: some Gesture {
        DragGesture(minimumDistance: 24)
            .onEnded { value in
                let width = value.translation.width
                guard abs(width) > 60, abs(width) > abs(value.translation.height) * 1.5 else { return }
                actions.step(width > 0 ? -1 : 1)
            }
    }
}

/// «‹ Октябрь 2026 ›»: a pill with two 44 pt arrows at its edges and the period between them, a menu of the spans; at
/// an edge of the history the arrow is off.
struct AnalyticsPeriodPill: View {
    let stepper: AnalyticsPage.Stepper
    let span: AnalyticsSpan
    let actions: AnalyticsActions

    var body: some View {
        HStack(spacing: 0) {
            arrow("chevron.left", "Предыдущий период", enabled: stepper.canGoBack) { actions.step(-1) }
            Menu {
                Picker("Период", selection: Binding(get: { span }, set: { actions.span($0) })) {
                    ForEach(AnalyticsSpan.allCases, id: \.self) { span in
                        Text(span.title).tag(span)
                    }
                }
            } label: {
                HStack(spacing: 3) {
                    Text(stepper.title)
                        .font(.subheadline.weight(.heavy))
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .contentTransition(.opacity)
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(PastelColor.muted.color)
                        .accessibilityHidden(true)
                }
                .foregroundStyle(PastelColor.ink.color)
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityLabel(stepper.title)
            .accessibilityHint("Выбрать неделю, месяц или год")
            .accessibilityAddTraits(.isHeader)
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment where stepper.canGoForward: actions.step(1)
                case .decrement where stepper.canGoBack: actions.step(-1)
                default: break
                }
            }
            arrow("chevron.right", "Следующий период", enabled: stepper.canGoForward) { actions.step(1) }
        }
        .background(PastelColor.card.color, in: Capsule())
        .motion(.snappy, value: stepper)
    }

    private func arrow(_ symbol: String, _ label: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.subheadline.weight(.bold))
                .foregroundStyle(PastelColor.ink.color)
                .frame(width: 44, height: 44)
                .contentShape(Circle())
        }
        .buttonStyle(.pressable)
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.35)
        .accessibilityLabel(label)
    }
}

/// A white card of 24 pt corners.
struct AnalyticsCard<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(PastelSpace.m)
            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: PastelRadius.card, style: .continuous))
    }
}

/// `CategoryBars.md`: «На что ушло» or «Откуда пришло» and the rows — each opens the category. The first rows show;
/// «Все N категорий» opens the rest (#814: the ring is gone — the rows say the same; #933: the tick of the period
/// before is gone too — its column says the change in words).
struct AnalyticsCategories: View {
    let title: String
    let kind: Record.Kind
    let rows: [AnalyticsPage.Row]
    let footnote: String

    /// Rows before «Все N категорий».
    static let folded = 3

    @State private var expanded = false

    var body: some View {
        TabSection {
            SectionHeader(title)
        } content: {
            VStack(spacing: 0) {
                ForEach(shown) { row in
                    NavigationLink(value: AnalyticsRoute(key: row.id, kind: kind)) {
                        AnalyticsRowView(row: row)
                    }
                    .buttonStyle(.rowPress(cornerRadius: 16))
                    .accessibilityLabel(row.spoken)
                    .accessibilityHint("Открыть операции")
                }
                if rows.count > Self.folded {
                    Button {
                        withAnimation(.snappy) { expanded.toggle() }
                    } label: {
                        HStack(spacing: 6) {
                            Text(expanded ? "Свернуть" : AnalyticsWords.allCategories(rows.count))
                            Image(systemName: expanded ? "chevron.up" : "chevron.down")
                                .font(.caption.weight(.bold))
                                .accessibilityHidden(true)
                        }
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.pressable)
                    .padding(.vertical, 4)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: PastelRadius.card, style: .continuous))
            if !footnote.isEmpty {
                SectionNote(footnote)
            }
        }
    }

    private var shown: ArraySlice<AnalyticsPage.Row> {
        expanded ? rows[...] : rows.prefix(Self.folded)
    }
}

/// A row: the circle, the name and the sum, a 6 pt bar, and the change or the
/// share in a column of its own. With accessibility type the bar goes under a stacked name and sum.
struct AnalyticsRowView: View {
    let row: AnalyticsPage.Row

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: 12) {
            Text(row.letter)
                .font(.subheadline.weight(.heavy))
                .foregroundStyle(PastelColor.pastelInk.color)
                .frame(width: RecordLineView.circle, height: RecordLineView.circle)
                .background(PastelColor.pastel(row.color).color, in: Circle())
                .dynamicTypeSize(...DynamicTypeSize.xLarge)
            VStack(alignment: .leading, spacing: 6) {
                let stacked = typeSize.isAccessibilitySize
                let layout = stacked
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
                layout {
                    Text(row.name)
                        .font(.subheadline.weight(.bold))
                        .lineLimit(stacked ? 3 : 1)
                    if !stacked {
                        Spacer(minLength: 0)
                    }
                    Text(row.amount)
                        .font(.subheadline.weight(.heavy).monospacedDigit())
                        .lineLimit(1)
                        // Shrinks rather than loses digits: «22 194 5…» on an SE with the largest type (#957)
                        .minimumScaleFactor(0.5)
                }
                .foregroundStyle(PastelColor.ink.color)
                HStack(spacing: 10) {
                    bar
                    Text(row.meta)
                        .font(.footnote.weight(.bold).monospacedDigit())
                        .foregroundStyle((row.metaIsMuted ? PastelColor.muted : .ink).color)
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                        .frame(minWidth: 72, alignment: .trailing)
                }
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 10)
        .frame(minHeight: RecordLineView.minHeight)
        .contentShape(Rectangle())
    }

    private var bar: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            ZStack(alignment: .leading) {
                Capsule().fill(PastelColor.track.color).frame(height: 6)
                Capsule().fill(PastelColor.ink.color).frame(width: width * row.bar, height: 6)
            }
            .frame(height: 12)
        }
        .frame(height: 12)
        .accessibilityHidden(true)
    }
}
