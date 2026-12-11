import SwiftUI

/// «Записать» as it is drawn, since #908 a screen of its own over the tabs (not a sheet), as a chat: no large title,
/// everything stacked from the field upwards — the answer to the last phrase right over the chips, earlier phrases of
/// this opening as quiet lines above it, «Требует внимания» folded into one line. With the keyboard up the answer stays
/// in sight: nothing to scroll for it. While the microphone works, what it hears in large type takes the bottom (board
/// «Голосовой ввод»). At the bottom, the composer of the board «Главная»: a pill field with its send button and the
/// round microphone, with the quick chips over it (#655).
struct CaptureScreen<Bar: View>: View {
    let voice: CaptureVoice
    let phrase: LastPhrase?
    let rows: [CaptureRow]
    /// «Отправить сейчас» under «Требует внимания» (`listOffersSendNow`).
    let listOffersSendNow: Bool
    let actions: CaptureActions
    let title: String
    /// «Закрыть» in the toolbar.
    let close: (() -> Void)?
    /// The quick chips over the field (#655): a tap writes the expense at once.
    let chips: [QuickChip]
    /// The field takes the keyboard when the screen shows: it opened from the field «Записать…».
    let focusesField: Bool
    @ViewBuilder let bar: () -> Bar

    @State private var text: String
    @State private var footer: String?
    /// The phrases answered before the current one, this opening: the last few, oldest first.
    @State private var earlier: [LastPhrase]
    /// The card as last drawn: it joins `earlier` when the next phrase takes its place.
    @State private var shownPhrase: LastPhrase?
    /// «Требует внимания» unfolded.
    @State private var showsAttention: Bool
    /// Grows with each typed phrase the phone could not keep: the error haptic. A kept one plays through the queue's
    /// own haptics (FT-251), as voice does.
    @State private var failures = 0
    @FocusState private var fieldFocused: Bool
    @Environment(\.openURL) private var openURL

    /// How many earlier phrases stay over the card.
    static var earlierLimit: Int { 3 }
    private static var end: String { "capture-end" }

    init(
        voice: CaptureVoice,
        phrase: LastPhrase?,
        rows: [CaptureRow],
        listOffersSendNow: Bool,
        actions: CaptureActions,
        title: String = "Записать",
        close: (() -> Void)? = nil,
        chips: [QuickChip] = [],
        focusesField: Bool = false,
        text: String = "",
        footer: String? = nil,
        earlier: [LastPhrase] = [],
        showsAttention: Bool = false,
        @ViewBuilder bar: @escaping () -> Bar
    ) {
        self.voice = voice
        self.phrase = phrase
        self.rows = rows
        self.listOffersSendNow = listOffersSendNow
        self.actions = actions
        self.title = title
        self.close = close
        self.chips = chips
        self.focusesField = focusesField
        self.bar = bar
        _text = State(initialValue: text)
        _footer = State(initialValue: footer)
        _earlier = State(initialValue: earlier)
        _shownPhrase = State(initialValue: phrase)
        _showsAttention = State(initialValue: showsAttention)
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                GeometryReader { geometry in
                    ScrollView {
                        feed
                            .padding(.horizontal, 16)
                            .padding(.vertical, 8)
                            // Short, the feed sits on the field, as a chat does
                            .frame(maxWidth: .infinity, minHeight: geometry.size.height, alignment: .bottom)
                    }
                    .defaultScrollAnchor(.bottom)
                    .scrollDismissesKeyboard(.interactively)
                }
                .background(PastelColor.background.color.ignoresSafeArea())
                // Each change of the bottom — a new phrase, «Отправляю…» → «Записал», the words heard, the keyboard —
                // brings the end back into sight; after a moment, once the new rows are laid out
                .task(id: feedKey) {
                    try? await Task.sleep(for: .milliseconds(120))
                    guard !Task.isCancelled else { return }
                    withAnimation(.smooth) { proxy.scrollTo(Self.end, anchor: .bottom) }
                }
            }
            .captureBottomBar { bottom }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.hidden, for: .navigationBar)
            .sensoryFeedback(.error, trigger: failures)
            .toolbar {
                if let close {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(action: close) {
                            Image(systemName: "xmark")
                                .font(.body.weight(.bold))
                                .foregroundStyle(PastelColor.ink.color)
                        }
                        .accessibilityLabel("Закрыть")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    SettingsButton(action: actions.openSettings)
                }
            }
            .task {
                // Opened from the field: the keyboard comes up with it
                if focusesField { fieldFocused = true }
            }
            .onChange(of: phrase) { _, next in phraseMoved(to: next) }
            // The Action Button starts the microphone from any tab: the keyboard gives way to it
            .onChange(of: voice.phase) {
                if voice.phase != .idle {
                    fieldFocused = false
                }
            }
            .onChange(of: voice.problemCount) {
                guard let problem = voice.problem, problem.needsKeyboard else { return }
                // What was heard before recognition broke off is not lost: it waits in the field
                if text.isEmpty {
                    text = voice.transcript()
                }
                fieldFocused = true
            }
        }
    }

    /// What moves the bottom: the scroll follows it.
    private var feedKey: [String] {
        (phrase?.progress ?? []) + rows.map(\.id.uuidString) + [
            String(describing: voice.phase), "\(earlier.count)", "\(showsAttention)", "\(fieldFocused)",
        ]
    }

    /// A new phrase took the card: the one before joins the quiet lines over it, if it came to an end.
    private func phraseMoved(to next: LastPhrase?) {
        defer { shownPhrase = next }
        guard let previous = shownPhrase, let id = previous.id, next?.id != id, previous.isSettled else { return }
        withAnimation(.snappy) {
            earlier.append(previous)
            earlier = Array(earlier.suffix(Self.earlierLimit))
        }
    }

    /// From the top down: earlier phrases, «Требует внимания», what the microphone could not do, the card, what the
    /// microphone hears — or the prompt when there is nothing yet.
    private var feed: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(earlier, id: \.progress) { previous in
                LastPhraseEarlierRow(phrase: previous, open: actions.open)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
            if !rows.isEmpty {
                attention
            }
            if let problem = voice.problem {
                CaptureProblemView(problem: problem) {
                    if let settings = URL(string: UIApplication.openSettingsURLString) {
                        openURL(settings)
                    }
                }
                .padding(16)
                .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            }
            if let phrase {
                LastPhraseCardView(
                    phrase: phrase,
                    open: actions.open,
                    openSettings: actions.openSettings,
                    sendNow: sendNow,
                    retry: retry,
                    delete: actions.deleteFromCard,
                    act: actions.actOnCard,
                    edit: actions.editRecord
                )
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
            if phrase == nil || voice.phase != .idle {
                CaptureVoiceHeader(voice: voice, cancel: actions.cancelVoice)
                    .padding(.horizontal, 4)
            }
            Color.clear.frame(height: 1).id(Self.end)
        }
        .motion(.snappy, value: phrase?.id)
        .motion(.smooth, value: rows.map(\.id))
    }

    /// Waiting, sending, refused, «не нашёл операцию» — what is not in «Записи», the card's phrase left out: one line
    /// that unfolds, so the card keeps its place over the field.
    private var attention: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Button {
                    withAnimation(.snappy) { showsAttention.toggle() }
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: rows.contains { $0.kind == .waiting } ? "clock" : "exclamationmark.circle")
                            .font(.subheadline.weight(.bold))
                        Text("Требует внимания · \(rows.count)")
                            .font(.subheadline.weight(.bold))
                        Image(systemName: "chevron.down")
                            .font(.caption.weight(.bold))
                            .rotationEffect(.degrees(showsAttention ? 180 : 0))
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(PastelColor.ink.color)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(.isHeader)
                .accessibilityValue(showsAttention ? "развёрнуто" : "свёрнуто")
                if listOffersSendNow {
                    Button("Отправить", action: sendNow)
                        .font(.subheadline.weight(.bold))
                        .buttonStyle(.borderless)
                        .foregroundStyle(PastelColor.ink.color)
                        .frame(minHeight: 44)
                        .accessibilityLabel("Отправить сейчас")
                }
            }
            if showsAttention {
                ForEach(rows) { row in
                    CaptureRowView(
                        row: row,
                        retry: retry,
                        remove: removeStuck,
                        delete: row.canDelete ? { delete(row.id) } : nil,
                        dismiss: row.canDismiss ? { dismiss(row.id) } : nil,
                        edit: row.canEdit ? { edit(row) } : nil
                    )
                    .transition(.opacity)
                }
                if CaptureRow.offersDismissAll(rows) {
                    Button("Убрать все", action: dismissAll)
                        .font(.subheadline.weight(.bold))
                        .buttonStyle(.borderless)
                        .foregroundStyle(PastelColor.ink.color)
                        .frame(minHeight: 44)
                        .accessibilityHint("Убрать с телефона всё, что сервер не записал")
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 4)
        .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }

    private func delete(_ id: UUID) {
        Task {
            let note = await actions.remove(id)
            showFooter(note, said: CaptureRow.deleteSpeech(note: note))
        }
    }

    /// «Исправить» (#923): the phrase into the field, the keyboard up, the row off the list — the server wrote nothing
    /// for it, so nothing is lost. Text already typed in the field stays: the phrase goes after it.
    private func edit(_ row: CaptureRow) {
        text = text.isEmpty ? row.text : text + " " + row.text
        fieldFocused = true
        Task {
            if let note = await actions.dismiss(row.id) { showFooter(note, said: note) }
        }
    }

    /// «Убрать все» (#923): what the server wrote nothing for, in one tap — not what waits or goes.
    private func dismissAll() {
        let ids = rows.filter(\.canDismiss).map(\.id)
        Task {
            var notes: [String] = []
            for id in ids {
                if let note = await actions.dismiss(id) { notes.append(note) }
            }
            let footer = notes.first
            showFooter(footer, said: footer ?? "Убрано: \(ids.count)")
        }
    }

    private func dismiss(_ id: UUID) {
        Task {
            let footer = await actions.dismiss(id)
            showFooter(footer, said: footer)
        }
    }

    /// Over the field: the bar of «Записи», what «…» of a row or the field could not do, the chips, the composer.
    private var bottom: some View {
        VStack(spacing: 8) {
            bar()
            if let footer {
                Text(footer)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 24)
            }
            if !chips.isEmpty {
                QuickChipsRow(chips: chips, write: actions.writeChip)
            }
            CaptureComposer(
                text: $text,
                focused: $fieldFocused,
                voice: voice,
                save: save,
                toggleVoice: {
                    fieldFocused = false
                    actions.toggleVoice()
                }
            )
        }
        .padding(.top, 8)
    }

    private func sendNow() {
        Task { await actions.sendNow() }
    }

    /// «Отправить ещё раз» of a record that does not go (#610), on the card and in the list alike.
    private func retry(_ id: UUID) {
        Task {
            let footer = await actions.retry(id)
            showFooter(footer, said: footer)
        }
    }

    /// «Убрать» of a record that does not go (#610): deleted from the phone as a waiting one, with the same note — the
    /// server may have written it.
    private func removeStuck(_ id: UUID) {
        Task {
            let note = await actions.remove(id)
            showFooter(note, said: CaptureRow.deleteSpeech(note: note))
        }
    }

    /// What «Удалить» / «Убрать» of «Требует внимания» could not do or asks to check, or what a typed phrase could not
    /// do (#543), over the field; VoiceOver hears `words` (#346), each time — the same note after the next «Удалить» is said again.
    /// «Удалить» says the footer's words or the card's «Удалено с телефона» (`CaptureRow.deleteSpeech`); «Убрать» only
    /// the footer — done, nothing said: the row goes, as it does for the eye. Not held for the microphone, unlike the
    /// card: the row's «…» and the typing are the user's own action, and VoiceOver speaks while they reach it anyway.
    private func showFooter(_ footer: String?, said words: String?) {
        withAnimation(.snappy) {
            self.footer = footer
        }
        if let words {
            AccessibilityNotification.Announcement(words).post()
        }
    }

    private func save() {
        let phrase = text
        // Cleared at once: Return and a tap on the send button together must not save the phrase twice
        text = ""
        Task {
            do {
                try await actions.add(phrase)
                showFooter(nil, said: nil)
                // The next phrase follows often: Return must not close the keyboard
                fieldFocused = true
            } catch {
                let problem = CaptureText.problem(error)
                if problem != nil {
                    text = phrase
                    failures += 1
                }
                // VoiceOver hears the words over the field, as after «Удалить» (#346, #543): the footer alone is not
                // read out, and the field still holds the phrase
                showFooter(problem, said: problem)
            }
        }
    }
}

extension View {
    /// The field at the bottom of the sheet: on iOS 26 a bar the list scrolls under with the system's edge effect — no
    /// opaque band of its own that would cut a card with a straight line (review of PR #661); before it, the screen's
    /// grey under the field.
    @ViewBuilder
    func captureBottomBar(@ViewBuilder _ content: () -> some View) -> some View {
        if #available(iOS 26.0, *) {
            safeAreaBar(edge: .bottom, spacing: 0, content: content)
        } else {
            safeAreaInset(edge: .bottom, spacing: 0) {
                content().background(PastelColor.background.color)
            }
        }
    }
}

/// What the microphone does now, as «Записать» needs it. The words heard come through `transcript`, read only by
/// `CaptureVoiceHeader`: each new word redraws that small view, not the screen with its card and rows (#652).
struct CaptureVoice {
    var phase: VoiceCapture.Phase = .idle
    var problem: VoiceProblem?
    /// Grows with each problem: the same one twice opens the keyboard twice.
    var problemCount = 0
    var transcript: @MainActor () -> String = { "" }
}

extension CaptureVoice {
    @MainActor
    init(_ capture: VoiceCapture) {
        self.init(
            phase: capture.phase,
            problem: capture.problem,
            problemCount: capture.problemCount,
            transcript: { capture.transcript }
        )
    }
}

extension CaptureRow {
    /// «Отправить сейчас» under «Требует внимания»: something waits, the card does not offer it already, and sending
    /// may go — after a refused token only new settings send again.
    static func listOffersSendNow(_ rows: [CaptureRow], cardOffers: Bool, configured: Bool, tokenRefused: Bool) -> Bool {
        !cardOffers && rows.contains { $0.kind == .waiting } && configured && !tokenRefused
    }

    /// «Убрать все» under «Требует внимания» (#923): two or more rows the server wrote nothing for.
    static func offersDismissAll(_ rows: [CaptureRow]) -> Bool {
        rows.filter(\.canDismiss).count >= 2
    }
}
