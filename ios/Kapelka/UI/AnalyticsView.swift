import SwiftUI

/// What Home's tiles ask of the tab «Аналитика» (#656): this kind, the current month. A new id each tap.
struct AnalyticsRequest: Equatable, Sendable {
    let id = UUID()
    let kind: Record.Kind
}

/// The tab «Аналитика» (#656) after the boards «Аналитика» of the Mini App and the way of Apple Card: week, month or
/// year, swiped or stepped back to the first record; expenses or income; the total with what it is compared with and
/// one insight; the bars by day; the categories as a ring and as rows — a row opens its operations. All from the copy
/// on the phone, so it shows without a connection too.
struct AnalyticsView: View {
    let model: AppModel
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
                refresh: { await analyticsModel().refresh() },
                category: { key in await analyticsModel().category(key) },
                openSettings: openSettings,
                openCapture: openCapture,
                regular: { [copy = model.services.copy] in
                    await RegularPaymentsSource.read(copy, choices: StoredRegularChoices.shared.read())
                },
                ask: AskService.live(model.services.accounts)
            ),
            records: model.records
        )
        .sheet(item: model.records.cardBinding(.analytics)) { RecordCardSheet(card: $0) }
        .recordsNoticeBar(model.records)
        .task { await analyticsModel().watch() }
        .task(id: model.queueState) { await analyticsModel().reload() }
        .task(id: request?.id) {
            guard let request, request.id != opened else { return }
            opened = request.id
            path = []
            await analyticsModel().open(request.kind)
        }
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
    /// «Регулярные платежи» (#719); none in the screenshots.
    var regular: (() async -> [RegularPayment])?
    /// «Спросить Kapelka» (roadmap №9); none in the screenshots.
    var ask: AskService?
}

/// Analytics as it is drawn, from its state alone: the screenshots of the boards take it without the app's services.
struct AnalyticsScreen: View {
    let state: AnalyticsModel.State
    let span: AnalyticsSpan
    let kind: Record.Kind
    @Binding var path: [AnalyticsRoute]
    var actions = AnalyticsActions()
    /// A tap on an operation opens its card; none in the screenshots.
    var records: RecordsList?

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    pickers
                    content
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            }
            // The last lines clear «Записать…» and the tabs over the bottom (UX audit 2026-12-06)
            .contentMargins(.bottom, 72, for: .scrollContent)
            .background(PastelColor.background.color.ignoresSafeArea())
            .refreshable { await actions.refresh() }
            .navigationTitle("Аналитика")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let regular = actions.regular {
                    ToolbarItem(placement: .topBarLeading) {
                        NavigationLink {
                            RegularPaymentsView(load: regular, records: records, choices: StoredRegularChoices.shared)
                        } label: {
                            // A word, not the icon alone (UI/UX audit 2026-12): «⇄» read as «swap»
                            Label("Регулярные", systemImage: "repeat")
                                .labelStyle(.titleOnly)
                        }
                        .accessibilityLabel("Регулярные платежи")
                    }
                }
                if let ask = actions.ask {
                    ToolbarItem(placement: .topBarTrailing) {
                        NavigationLink {
                            AskView(service: ask)
                        } label: {
                            Label("Спросить", systemImage: "questionmark.bubble")
                                .labelStyle(.titleOnly)
                        }
                        .accessibilityLabel("Спросить Kapelka")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    SettingsButton(action: actions.openSettings)
                }
            }
            .navigationDestination(for: AnalyticsRoute.self) { route in
                AnalyticsCategoryView(key: route.key, state: state, load: actions.category, records: records)
            }
        }
    }

    private var pickers: some View {
        VStack(spacing: 10) {
            Picker("Период", selection: Binding(get: { span }, set: { actions.span($0) })) {
                ForEach(AnalyticsSpan.allCases, id: \.self) { span in
                    Text(span.title).tag(span)
                }
            }
            Picker("Что показать", selection: Binding(get: { kind }, set: { actions.kind($0) })) {
                Text("Расходы").tag(Record.Kind.expense)
                Text("Доходы").tag(Record.Kind.income)
            }
        }
        .pickerStyle(.segmented)
        .sensoryFeedback(.selection, trigger: span)
        .sensoryFeedback(.selection, trigger: kind)
    }

    @ViewBuilder private var content: some View {
        switch state {
        case .loading:
            HomeNote(text: "Считаю…")
        case .noCopy:
            HomeNote(text: "Загружаю ваши записи. Нужна связь с сервером — потяните вниз, чтобы попробовать ещё раз.")
        case let .ready(page):
            // One period of recording only: nothing to step to (`monthStepper` of the Mini App)
            if page.stepper.canGoBack || page.stepper.canGoForward {
                AnalyticsStepper(stepper: page.stepper, step: actions.step)
            }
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
                AnalyticsCard {
                    AnalyticsBarChart(data: chart)
                        // A new period is a new chart: the finger's bar of the old one goes
                        .id(page.period)
                }
                AnalyticsCategories(legend: legend, rows: rows, footnote: footnote)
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

/// «‹ Октябрь 2026 ›»: two 44 pt circles at the edges and the period between them; at an edge the button is off.
struct AnalyticsStepper: View {
    let stepper: AnalyticsPage.Stepper
    let step: (Int) -> Void

    var body: some View {
        HStack(spacing: 8) {
            button("chevron.left", "Предыдущий период", enabled: stepper.canGoBack) { step(-1) }
            Spacer(minLength: 0)
            Text(stepper.title)
                .font(.headline.weight(.heavy))
                .foregroundStyle(PastelColor.ink.color)
                .multilineTextAlignment(.center)
                .contentTransition(.opacity)
                .accessibilityAddTraits(.isHeader)
                .accessibilityAdjustableAction { direction in
                    switch direction {
                    case .increment where stepper.canGoForward: step(1)
                    case .decrement where stepper.canGoBack: step(-1)
                    default: break
                    }
                }
            Spacer(minLength: 0)
            button("chevron.right", "Следующий период", enabled: stepper.canGoForward) { step(1) }
        }
        .animation(.snappy, value: stepper)
    }

    private func button(_ symbol: String, _ label: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.body.weight(.bold))
                .foregroundStyle(PastelColor.ink.color)
                .frame(width: 44, height: 44)
                .background(PastelColor.card.color, in: Circle())
        }
        .buttonStyle(.plain)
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

/// `CategoryBars.md`: «По категориям» with the legend of the tick, the ring, and the rows — each opens the category.
struct AnalyticsCategories: View {
    let legend: String?
    let rows: [AnalyticsPage.Row]
    let footnote: String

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
                if rows.contains(where: { $0.amountMinor > 0 }) {
                    AnalyticsDonut(rows: rows)
                        .padding(.vertical, 12)
                }
                ForEach(rows) { row in
                    NavigationLink(value: AnalyticsRoute(key: row.id)) {
                        AnalyticsRowView(row: row)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(row.spoken)
                    .accessibilityHint("Открыть операции")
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
