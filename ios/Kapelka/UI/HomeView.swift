import SwiftUI

/// The tab «Главная» (#482) after the board «Главная» of the Mini App: the balance card, the month's tiles, what waits in
/// the queue and the newest records — all from the copy on the phone, so it shows without a connection too. No composer
/// at the bottom: on the phone that is the tab «Записать» and the Action Button.
struct HomeView: View {
    let model: AppModel
    let openSettings: () -> Void
    /// «Все» and a record: the tab «Записи».
    let openRecords: () -> Void
    /// The queue's line: the tab «Записать», where the queue is.
    let openCapture: () -> Void
    /// «Сверка по выписке» (#628).
    var openStatement: (() -> Void)?

    @State private var home: HomeModel

    init(model: AppModel, openSettings: @escaping () -> Void, openRecords: @escaping () -> Void,
         openCapture: @escaping () -> Void, openStatement: (() -> Void)? = nil) {
        self.model = model
        self.openSettings = openSettings
        self.openRecords = openRecords
        self.openCapture = openCapture
        self.openStatement = openStatement
        _home = State(initialValue: HomeModel(copy: model.services.copy, memory: model.services.balanceCheck))
    }

    var body: some View {
        HomeScreen(
            state: home.state,
            refresh: { await home.refresh() },
            openSettings: openSettings,
            openRecords: openRecords,
            openCapture: openCapture,
            openStatement: openStatement,
            records: model.records
        )
        .sheet(item: model.records.cardBinding(.home)) { RecordCardSheet(card: $0) }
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
    /// «Сверка по выписке» (#628): over the tabs; none in the screenshots of the boards of Home.
    var openStatement: (() -> Void)?
    /// A tap on a record opens its card (#653); none in the screenshots — then it opens «Записи».
    var records: RecordsList?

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
            .toolbar {
                if let openStatement {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(action: openStatement) {
                            Label("Сверка по выписке", systemImage: "doc.text.magnifyingglass")
                        }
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
                HomeBalanceCard(card: summary.card)
                HomeTiles(income: summary.income, expense: summary.expense, note: summary.monthNote)
                if let queued = summary.queued {
                    HomeQueueLine(text: queued, action: openCapture)
                }
                HomeRecent(days: summary.days, openRecords: openRecords, records: records)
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

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
            layout {
                tile(income, background: .pastel("mint"), ink: .mintInk)
                tile(expense, background: .pastel("peach"), ink: .peachInk)
            }
            if let note {
                Text(note)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
                    .padding(.horizontal, 4)
            }
        }
    }

    private func tile(_ tile: HomeSummary.Tile, background: PastelColor, ink: PastelColor) -> some View {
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
        .accessibilityHint("Открыть вкладку «Записать»")
    }
}
