import SwiftUI

/// The tab «Записи» (FT-220; since #483 the copy on the phone): the whole history by day, standard iOS components with
/// Pastel's chips. The search field and the chips narrow it (boards «История · «такси» + Наличные», «История · ничего
/// не найдено»). Pull to refresh. A swipe deletes, with «Вернуть» on the bar at the bottom for 5 s; a tap opens the
/// record card (#653; a leading swipe — its categories, a long press — a menu). FT-254: the line over the list says how fresh it is, each day's header has its total,
/// a tap on «Записал: …» scrolls to its record and lights it. Notes about edits the server did not take as asked sit
/// over the days. #499: the days are Pastel's cards on the grey of the screen, a row is `RecordLineView` — the system
/// `List` stays under them for the swipe and VoiceOver. Without a session (the server closed it) the history is the
/// copy on the phone, with «Войдите снова, чтобы правки ушли» and the sign-in over it.
struct RecordsView: View {
    let list: RecordsList
    let openSettings: () -> Void
    /// Set while signed out with a copy on the phone (`RecordsTab.signedOutCopy`): the note's button opens the sign-in.
    var signIn: (() -> Void)?
    /// «Сверка по выписке» (#628), in this header since #815; `nil` — no client, the screenshots.
    var openStatement: (() -> Void)?

    /// The line over the list: where «вкладка сверху» scrolls to.
    private static let top = "records-top"
    /// Long enough for the scroll to bring the row in: off screen a row of the list is not there, and VoiceOver's focus
    /// goes only to a row that is.
    private static let focusDelay: Duration = .milliseconds(500)

    /// The row VoiceOver reads: the one a tap on «Записал: …» scrolled to (#285).
    @AccessibilityFocusState private var focusedRecord: String?
    /// «Удерживайте запись…» was closed (UX audit 2026-12-06: nobody finds the long press).
    @AppStorage("records.longPressHintClosed") private var hintClosed = false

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
            .sheet(item: list.cardBinding(.records)) { RecordCardSheet(card: $0) }
            .navigationTitle("Записи")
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

    /// The search and the chips have something to narrow.
    private var filters: Bool {
        switch list.screen {
        case .list, .nothingFound: true
        default: false
        }
    }

    private var records: some View {
        List {
            if let signIn {
                Section {
                    RecordsSignInNote(signIn: signIn)
                        .id(Self.top)
                        .listRowBackground(PastelColor.card.color)
                }
            }
            if filters {
                Section {
                    RecordsFilterChips(list: list)
                        // The top of the list since the line «Обновлено…» went (#817); under the sign-in note the note
                        .id(signIn == nil ? Self.top : "records-filters")
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                }
            }
            if !list.notes.isEmpty, filters || list.screen == .empty {
                Section {
                    ForEach(list.notes) { note in
                        RecordsNoteView(note: note, list: list)
                            .listRowBackground(PastelColor.card.color)
                    }
                }
            }
            if list.screen == .list {
                if let summary = list.summary {
                    Section {
                        HStack {
                            Text(summary)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(PastelColor.muted.color)
                            Spacer()
                            Button("Сбросить", action: list.resetQuery)
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(PastelColor.ink.color)
                        }
                        .listRowBackground(Color.clear)
                    }
                } else if RecordsTab.showsCaption(list.status, signInNote: signIn != nil) {
                    Section {
                        RecordsCaptionView(list: list)
                            .id("records-caption")
                            .listRowBackground(Color.clear)
                    }
                }
                if !hintClosed, list.summary == nil {
                    Section {
                        RecordsLongPressHint { hintClosed = true }
                            .listRowBackground(PastelColor.card.color)
                    }
                }
                ForEach(list.days) { day in
                    Section {
                        ForEach(day.rows) { row in
                            RecordsRowView(row: row, list: list, focus: $focusedRecord)
                        }
                    } header: {
                        DayHeader(day: day)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(.compact)
        // Pastel's grey under the days' cards (`bg`), in both themes
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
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
                description: Text("Скажите или напишите трату в поле «Записать…» внизу")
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

/// A row of «Записи»: the record's line, its swipes and menu. A view of its own (#658): the highlight after a scroll is
/// read here, so lighting one row draws the rows on screen again, not the whole list.
private struct RecordsRowView: View {
    let row: RecordRow
    let list: RecordsList
    /// The row VoiceOver reads after a scroll (#285).
    let focus: AccessibilityFocusState<String?>.Binding

    var body: some View {
        let lit = list.highlighted == row.id
        Button {
            list.openCard(for: row.id)
        } label: {
            RecordLineView(line: row.line)
        }
        // In a button the name and the amount keep their own colours, not the tint
        .buttonStyle(.plain)
        // «!» opens the same card, with why and «Да, верно» over the fields (FT-254)
        .accessibilityHint(row.needsReview ? "Почему «проверить» и изменить запись" : "Изменить запись")
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            Button(role: .destructive) {
                Task { await list.delete(row.id) }
            } label: {
                Label("Удалить", systemImage: "trash")
            }
            // The screen's black-or-white tint would make it white on white in the dark theme
            .tint(.red)
        }
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            Button {
                list.openCard(for: row.id, step: .category)
            } label: {
                Label("Категория", systemImage: "tag")
            }
            .tint(.indigo)
        }
        .contextMenu { RecordRowMenu(list: list, id: row.id) }
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
        .listRowSeparator(.hidden)
        // The tapped row lights for a second, as a pressed row does
        .listRowBackground(
            (lit ? PastelColor.track : PastelColor.card).color
                .animation(.easeOut(duration: 0.4), value: lit)
        )
        // The highlight is a colour only: VoiceOver comes to the row (#285)
        .accessibilityFocused(focus, equals: row.id)
    }
}

/// The day over its card (FT-254, board «История»): «Сегодня, 14 октября» on the left, 13 pt bold; the day's net in
/// сум on the right, 13 pt heavy — above zero `income` with «+», as income is in the rows and in the Mini App's history;
/// the rest `muted`. With large type the net goes under the day. VoiceOver hears it as one: «Сегодня, 14 октября ·
/// −210 400 сум».
/// Once, until closed: the long press on a row is the short way to a category, a repeat or a delete.
private struct RecordsLongPressHint: View {
    let close: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "hand.tap")
                .font(.body.weight(.medium))
                .foregroundStyle(PastelColor.ink.color)
                .accessibilityHidden(true)
            Text("Удерживайте запись — быстрое меню. Смахните вправо — категория, влево — удалить.")
                .font(.subheadline)
                .foregroundStyle(PastelColor.ink.color)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
            Button(action: close) {
                Image(systemName: "xmark")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(PastelColor.muted.color)
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Закрыть подсказку")
        }
    }
}

private struct DayHeader: View {
    let day: RecordDay

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
        layout {
            Text(verbatim: day.title)
                .fontWeight(.bold)
                .foregroundStyle(PastelColor.muted.color)
            if !typeSize.isAccessibilitySize {
                Spacer(minLength: 8)
            }
            if let total = day.total {
                Text(verbatim: total.text)
                    .fontWeight(.heavy)
                    .monospacedDigit()
                    .foregroundStyle((total.isIncome ? PastelColor.income : PastelColor.muted).color)
                    .lineLimit(1)
                    .layoutPriority(1)
            }
        }
        .font(.footnote)
        // The system's capitals of a grouped list's header: the board writes the day as it is
        .textCase(nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(day.header)
        .accessibilityAddTraits(.isHeader)
    }
}

/// Over the history while signed out (#499): the session ended, the history is the copy on the phone, the edits wait in
/// the queue — and the way to sign in again.
private struct RecordsSignInNote: View {
    let signIn: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(RecordsTab.signInNote)
                    .font(.body.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                Text(RecordsTab.signInDetail)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
            }
            .accessibilityElement(children: .combine)
            Button(RecordsTab.signInButton, action: signIn)
                .buttonStyle(.pastelPrimary)
        }
        .padding(.vertical, 8)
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

