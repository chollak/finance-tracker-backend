import SwiftUI

/// What Home's tiles ask of the tab «Обзор» (#656): this kind, the current month. A new id each tap.
struct AnalyticsRequest: Equatable, Sendable {
    let id = UUID()
    let kind: Record.Kind
}

/// The tab «Обзор» (#656, #814; «Аналитика» before) after the boards «Аналитика» of the Mini App and the way of Apple
/// Card: one row on top — the period, stepped or chosen, and expenses or income; the total with what it is compared
/// with and one insight; the categories, the first three and the rest on a tap — a row opens its operations; the bars by
/// day; and «Дальше»: the forecast, the goals, the regular payments and «Спросить Kapelka». All but the goals and the
/// answers from the copy on the phone, so it shows without a connection too.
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
            kind: analytics?.kind ?? .expense,
            path: $path,
            actions: AnalyticsActions(
                span: { span in Task { await analyticsModel().show(span: span) } },
                kind: { kind in Task { await analyticsModel().show(kind: kind) } },
                step: { delta in Task { await analyticsModel().step(delta) } },
                refresh: {
                    await analyticsModel().refresh()
                    await goals.load()
                },
                category: { key in await analyticsModel().category(key) },
                openSettings: openSettings,
                openCapture: openCapture,
                regular: { [copy = model.services.copy] in
                    await RegularPaymentsSource.read(copy, choices: StoredRegularChoices.shared.read())
                },
                ask: AskService.live(model.services.accounts)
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
            await analyticsModel().open(request.kind)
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
}

/// What the screen asks of its model.
struct AnalyticsActions {
    var span: (AnalyticsSpan) -> Void = { _ in }
    var kind: (Record.Kind) -> Void = { _ in }
    var step: (Int) -> Void = { _ in }
    var refresh: () async -> Void = {}
    var category: (String) async -> AnalyticsCategoryPage? = { _ in nil }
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
    let kind: Record.Kind
    @Binding var path: [AnalyticsRoute]
    var actions = AnalyticsActions()
    /// «Дальше» under the chart (#814).
    var next = AnalyticsNext()
    /// A tap on an operation opens its card; none in the screenshots.
    var records: RecordsList?

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    AnalyticsControls(stepper: stepper, span: span, kind: kind, actions: actions)
                    content
                    AnalyticsNextSection(next: next, actions: actions, records: records)
                        .padding(.top, 12)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            }
            // The last lines clear «Записать…» and the tabs over the bottom (UX audit 2026-12-06)
            .contentMargins(.bottom, 72, for: .scrollContent)
            .background(PastelColor.background.color.ignoresSafeArea())
            .refreshable { await actions.refresh() }
            .navigationTitle("Обзор")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    SettingsButton(action: actions.openSettings)
                }
            }
            .navigationDestination(for: AnalyticsRoute.self) { route in
                AnalyticsCategoryView(key: route.key, state: state, load: actions.category, records: records)
            }
        }
    }

    /// The period of the page; before it is counted — the span alone, with nothing to step to.
    private var stepper: AnalyticsPage.Stepper {
        if case let .ready(page) = state { return page.stepper }
        return AnalyticsPage.Stepper(title: span.title, canGoBack: false, canGoForward: false)
    }

    @ViewBuilder private var content: some View {
        switch state {
        case .loading:
            HomeNote(text: "Считаю…")
        case .noCopy:
            HomeNote(text: "Загружаю ваши записи. Нужна связь с сервером — потяните вниз, чтобы попробовать ещё раз.")
        case let .ready(page):
            switch page.content {
            case let .empty(title, text, action):
                ContentUnavailableView {
                    Label(title, systemImage: "chart.bar.xaxis")
                } description: {
                    Text(text)
                } actions: {
                    if let action {
                        Button(action, action: actions.openCapture)
                            .buttonStyle(PrimaryButtonStyle())
                            .frame(maxWidth: 260)
                    }
                }
                .padding(.top, 24)
            case let .data(hero, chart, legend, rows, footnote):
                AnalyticsHeroCard(hero: hero)
                    .simultaneousGesture(swipe)
                    .accessibilityAction(named: "Предыдущий период") { actions.step(-1) }
                    .accessibilityAction(named: "Следующий период") { actions.step(1) }
                AnalyticsCategories(legend: legend, rows: rows, footnote: footnote)
                    // A new period folds the rows back to the first three
                    .id(page.period)
                AnalyticsCard {
                    AnalyticsBarChart(data: chart)
                        // A new period is a new chart: the finger's bar of the old one goes
                        .id(page.period)
                }
            }
        }
    }

    /// A swipe over the total steps to the period before or after, as Apple Card's chart does: the chart itself keeps
    /// the finger for picking a bar.
    private var swipe: some Gesture {
        DragGesture(minimumDistance: 24)
            .onEnded { value in
                let width = value.translation.width
                guard abs(width) > 60, abs(width) > abs(value.translation.height) * 1.5 else { return }
                actions.step(width > 0 ? -1 : 1)
            }
    }
}

/// The one row on top (#814): the period pill «‹ Декабрь 2026 ›» — its name opens Неделя / Месяц / Год — and
/// Расходы / Доходы beside it. With large type the kinds go under it. By the type size, not by what fits: stepping
/// from «Май» to «Сентябрь» must not move the row — a long name scales down a little in its pill instead.
struct AnalyticsControls: View {
    let stepper: AnalyticsPage.Stepper
    let span: AnalyticsSpan
    let kind: Record.Kind
    let actions: AnalyticsActions

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            if typeSize > .xLarge {
                VStack(spacing: 10) {
                    AnalyticsPeriodPill(stepper: stepper, span: span, actions: actions)
                    kinds
                }
            } else {
                HStack(spacing: 6) {
                    AnalyticsPeriodPill(stepper: stepper, span: span, actions: actions)
                    kinds.fixedSize()
                }
            }
        }
        .sensoryFeedback(.selection, trigger: span)
        .sensoryFeedback(.selection, trigger: kind)
    }

    private var kinds: some View {
        AnalyticsKindSwitch(kind: kind, choose: actions.kind)
    }
}

/// Расходы / Доходы as two pills in a 44 pt capsule (#814): narrower than the system's segmented control, so it fits
/// beside the period pill on a 390 pt screen.
struct AnalyticsKindSwitch: View {
    let kind: Record.Kind
    let choose: (Record.Kind) -> Void

    var body: some View {
        HStack(spacing: 0) {
            segment("Расходы", .expense)
            segment("Доходы", .income)
        }
        .padding(3)
        .background(PastelColor.track.color, in: Capsule())
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Что показать")
    }

    private func segment(_ title: String, _ value: Record.Kind) -> some View {
        let selected = kind == value
        return Button { choose(value) } label: {
            Text(title)
                .font(.footnote.weight(selected ? .bold : .semibold))
                .foregroundStyle((selected ? PastelColor.ink : .muted).color)
                .lineLimit(1)
                .padding(.horizontal, 10)
                .frame(maxWidth: .infinity, minHeight: 38)
                .background(selected ? PastelColor.card.color : .clear, in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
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
        .animation(.snappy, value: stepper)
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

/// `AnalyticsHero.md`: a `primary` card — the period, the sum and «сум», the comparison, and under a line the insight.
struct AnalyticsHeroCard: View {
    let hero: AnalyticsPage.Hero

    @ScaledMetric(relativeTo: .largeTitle) private var amountSize: CGFloat = 46

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(hero.label)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(PastelColor.onPrimaryMuted.color)
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(hero.amount)
                    .font(.system(size: amountSize, weight: .bold).monospacedDigit())
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                    .contentTransition(.numericText())
                Text("сум")
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(PastelColor.onPrimaryMuted.color)
            }
            if let compare = hero.compare {
                Text(compare)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.onPrimaryMuted.color)
            }
            if let insight = hero.insight {
                Rectangle()
                    .fill(PastelColor.heroTrack.color)
                    .frame(height: 1)
                    .padding(.top, 6)
                    .accessibilityHidden(true)
                Text(insight)
                    .font(.subheadline.weight(.bold))
                    .padding(.top, 4)
            }
        }
        .foregroundStyle(PastelColor.onPrimary.color)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(20)
        .background(PastelColor.primary.color, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
        .accessibilityElement(children: .combine)
        .animation(.smooth, value: hero)
    }
}

/// A white card of 24 pt corners.
struct AnalyticsCard<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
}

/// `CategoryBars.md`: «По категориям» with the legend of the tick and the rows — each opens the category. The first
/// three rows show; «Все N категорий» opens the rest (#814: the ring is gone — the rows say the same).
struct AnalyticsCategories: View {
    let legend: String?
    let rows: [AnalyticsPage.Row]
    let footnote: String

    /// Rows before «Все N категорий».
    static let folded = 3

    @State private var expanded = false
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // With accessibility type the legend goes under the title: beside it both broke in two
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
            layout {
                Text("По категориям")
                    .font(.title3.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .accessibilityAddTraits(.isHeader)
                if !typeSize.isAccessibilitySize {
                    Spacer(minLength: 0)
                }
                if let legend {
                    HStack(spacing: 6) {
                        RoundedRectangle(cornerRadius: 1).fill(PastelColor.muted.color).frame(width: 2, height: 12)
                        Text(legend)
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(PastelColor.muted.color)
                    // VoiceOver hears the comparison in every row instead
                    .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 4)
            .padding(.top, 4)
            VStack(spacing: 0) {
                ForEach(shown) { row in
                    NavigationLink(value: AnalyticsRoute(key: row.id)) {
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
            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            Text(footnote)
                .font(.footnote.weight(.medium))
                .foregroundStyle(PastelColor.muted.color)
                .padding(.horizontal, 4)
        }
    }

    private var shown: ArraySlice<AnalyticsPage.Row> {
        expanded ? rows[...] : rows.prefix(Self.folded)
    }
}

/// A row: the circle, the name and the sum, a 6 pt bar with the 2×12 tick of the period before, and the change or the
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
                }
                .foregroundStyle(PastelColor.ink.color)
                HStack(spacing: 10) {
                    bar
                    Text(row.meta)
                        .font(.footnote.weight(.bold).monospacedDigit())
                        .foregroundStyle((row.metaIsMuted ? PastelColor.muted : .ink).color)
                        .lineLimit(1)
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
                if let tick = row.tick {
                    RoundedRectangle(cornerRadius: 1)
                        .fill(PastelColor.muted.color)
                        .frame(width: 2, height: 12)
                        .overlay(RoundedRectangle(cornerRadius: 1).stroke(PastelColor.card.color, lineWidth: 2).padding(-2))
                        .offset(x: max(0, min(width - 2, width * tick - 1)))
                }
            }
            .frame(height: 12)
        }
        .frame(height: 12)
        .accessibilityHidden(true)
    }
}
