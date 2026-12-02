import SwiftUI

/// The tab «Записи» (FT-220; since #483 the copy on the phone): the whole history by day, standard iOS components with
/// Pastel's chips. The search field and the chips narrow it (boards «История · «такси» + Наличные», «История · ничего
/// не найдено»). Pull to refresh. A swipe deletes, with «Вернуть» on the bar at the bottom for 5 s; a tap opens the
/// sheet of categories (FT-221). FT-254: the line over the list says how fresh it is, each day's header has its total,
/// a tap on «Записал: …» scrolls to its record and lights it. Notes about edits the server did not take as asked sit
/// over the days.
struct RecordsView: View {
    let list: RecordsList
    let openSettings: () -> Void

    /// The line over the list: where «вкладка сверху» scrolls to.
    private static let top = "records-top"
    /// Long enough for the scroll to bring the row in: off screen a row of the list is not there, and VoiceOver's focus
    /// goes only to a row that is.
    private static let focusDelay: Duration = .milliseconds(500)

    /// The row VoiceOver reads: the one a tap on «Записал: …» scrolled to (#285).
    @AccessibilityFocusState private var focusedRecord: String?

    var body: some View {
        @Bindable var list = list
        NavigationStack {
            ScrollViewReader { proxy in
                records
                    // `initial`: the tab may first appear with the scroll already asked for
                    .onChange(of: list.scroll, initial: true) {
                        scroll(proxy)
                    }
            }
            .overlay { placeholder }
            .recordsNoticeBar(list)
            // The system's indicator alone: the line over the list stays as it was
            .refreshable { await list.refresh(pulled: true) }
            .searchable(
                text: $list.query.text,
                placement: .navigationBarDrawer(displayMode: .always),
                prompt: "Такси, кафе, 25 000…"
            )
            .sheet(item: $list.picker) { CategorySheet(picker: $0) }
            .navigationTitle("Записи")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    SettingsButton(action: openSettings)
                }
            }
        }
    }

    /// The search and the chips have something to narrow.
    private var filters: Bool {
        switch list.screen {
        case .list, .nothingFound: true
        default: false
        }
    }

    private var records: some View {
        List {
            if filters {
                Section {
                    RecordsFilterChips(list: list)
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                }
            }
            if !list.notes.isEmpty, filters || list.screen == .empty {
                Section {
                    ForEach(list.notes) { note in
                        RecordsNoteView(note: note, list: list)
                    }
                }
            }
            if list.screen == .list {
                if let summary = list.summary {
                    Section {
                        HStack {
                            Text(summary)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                            Spacer()
                            Button("Сбросить", action: list.resetQuery)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(PastelColor.ink.color)
                        }
                    }
                } else if list.status != nil {
                    Section {
                        RecordsCaptionView(list: list)
                            .id(Self.top)
                    }
                }
                ForEach(list.days) { day in
                    Section {
                        ForEach(day.rows) { row in
                            recordRow(row)
                                // The system's look of a tapped row, for a second
                                .listRowBackground(row.id == list.highlighted ? Color(uiColor: .systemGray4) : nil)
                                // The highlight is a colour only: VoiceOver comes to the row (#285)
                                .accessibilityFocused($focusedRecord, equals: row.id)
                        }
                    } header: {
                        DayHeader(day: day)
                    }
                }
            }
        }
        .animation(.easeOut(duration: 0.4), value: list.highlighted)
    }

    /// Once per request: to the record, or to the top when it is not in the history. VoiceOver follows to the record.
    private func scroll(_ proxy: ScrollViewProxy) {
        guard let scroll = list.scroll else { return }
        list.scrolled(scroll.number)
        withAnimation {
            switch scroll.target {
            case let .record(id):
                proxy.scrollTo(id, anchor: .center)
            case .top:
                // The first row under the title; the large title stays collapsed — `ScrollViewReader` cannot reach
                // above the first row (PR #170, «Известно»)
                proxy.scrollTo(Self.top, anchor: .top)
            }
        }
        guard let row = RecordsFocus.row(after: scroll) else { return }
        Task {
            try? await Task.sleep(for: Self.focusDelay)
            focusedRecord = row
        }
    }

    private func recordRow(_ row: RecordRow) -> some View {
        Button {
            list.openPicker(for: row.id)
        } label: {
            RecordRowView(row: row)
        }
        // «!» opens the same sheet, with why and «Да, верно» over the categories (FT-254)
        .accessibilityHint(row.needsReview ? "Почему «проверить» и сменить категорию" : "Сменить категорию")
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            Button(role: .destructive) {
                Task { await list.delete(row.id) }
            } label: {
                Label("Удалить", systemImage: "trash")
            }
            // The screen's black-or-white tint would make it white on white in the dark theme
            .tint(.red)
        }
    }

    @ViewBuilder
    private var placeholder: some View {
        switch list.screen {
        case .list:
            EmptyView()
        case .loading:
            VStack(spacing: 12) {
                ProgressView()
                Text("Загружаю записи с сервера…")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        case .empty:
            ContentUnavailableView(
                "Записей пока нет",
                systemImage: "tray",
                description: Text("Скажите или напишите трату во вкладке «Записать»")
            )
        case let .nothingFound(text):
            ContentUnavailableView {
                Label(RecordsFilters.nothingFoundTitle, systemImage: "magnifyingglass")
            } description: {
                Text(text)
            } actions: {
                Button(RecordsFilters.resetAll, action: list.resetQuery)
                    .buttonStyle(.pastelPrimary)
                    .fixedSize()
            }
        case .notConfigured:
            ContentUnavailableView {
                Label("Нет адреса сервера", systemImage: "gearshape")
            } description: {
                Text("Укажите его в настройках — и здесь появятся записи")
            } actions: {
                // Pastel's secondary button: `.bordered` takes the black-or-white tint (#488)
                Button("Настройки", action: openSettings)
                    .buttonStyle(.pastelSecondary)
            }
        case .signedOut:
            // A moment only: the tab shows the sign-in once the session is forgotten (#454)
            ContentUnavailableView("Нужно войти", systemImage: "person.crop.circle.badge.exclamationmark")
        case let .failed(failure):
            // No copy yet, and why: «Нет связи», «Сервер не ответил», «Сервер просит подождать» — as the card on
            // «Записать» says it; a refusal — «Сервер не принял запрос» (#282)
            ContentUnavailableView {
                Label(failure.title, systemImage: failure.systemImage)
            } description: {
                // Only while no answer came: a server that refused has answered
                if case .later = failure {
                    Text("Записи появятся, когда сервер ответит")
                }
            } actions: {
                Button("Повторить") {
                    Task { await list.refresh(pulled: true) }
                }
                .buttonStyle(.pastelSecondary)
            }
        }
    }
}

/// «Сегодня · −120 000 сум · +12,00 USD» (FT-254): a net above zero green with «+», as income is in the rows and in the
/// Mini App's history; the rest in the header's own colour. One text, so it wraps as one at the large sizes.
private struct DayHeader: View {
    let day: RecordDay

    var body: some View {
        day.totals.reduce(Text(verbatim: day.title)) { header, total in
            // A style on the rest would apply on top of the header's own grey and pale it
            let amount = total.isIncome ? Text(verbatim: total.text).foregroundStyle(.green) : Text(verbatim: total.text)
            return Text("\(header) · \(amount)")
        }
        .accessibilityLabel(day.header)
    }
}

/// Where VoiceOver's focus goes after a scroll (#285): to the record's row when it is on the loaded pages; at the top of
/// the tab it stays where it was.
enum RecordsFocus {
    static func row(after scroll: RecordsScroll) -> String? {
        guard case let .record(id) = scroll.target else { return nil }
        return id
    }
}

/// How a row of «Записи» lays out at a text size.
enum RecordRowLayout {
    /// At the accessibility sizes the amount goes under the title: side by side the title shrank to «С…» and a long
    /// one to a lone «…» (FT-220 review).
    static func stacks(at size: DynamicTypeSize) -> Bool {
        size.isAccessibilitySize
    }
}

/// The note or the merchant, «категория · счёт» under it, the amount with its sign; «проверить» as a mark.
private struct RecordRowView: View {
    let row: RecordRow

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let stacked = RecordRowLayout.stacks(at: typeSize)
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
        layout {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    // In a button: without its own style the title would take the tint
                    Text(row.title)
                        .foregroundStyle(.primary)
                        .lineLimit(2)
                    if row.needsReview {
                        Image(systemName: "exclamationmark.circle")
                            .foregroundStyle(.orange)
                            .accessibilityLabel("Проверить")
                    }
                }
                if !row.details.isEmpty {
                    // Two lines: at the largest sizes before the accessibility ones the account's name was cut off
                    Text(row.details)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
            if !stacked {
                Spacer(minLength: 8)
            }
            Text(row.amount)
                .monospacedDigit()
                .foregroundStyle(row.isIncome ? Color.green : Color.primary)
                .lineLimit(1)
                // Digit groups hold together with non-breaking spaces: under the title it shrinks rather than cuts
                .minimumScaleFactor(stacked ? 0.7 : 1)
                .layoutPriority(1)
        }
        .accessibilityElement(children: .combine)
    }
}
