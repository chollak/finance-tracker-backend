import SwiftUI

/// «Записать» as it is drawn (#652), in Pastel like Home and «Записи»: the grey of the screen, the large title, what
/// the microphone hears in large type at the top (board «Голосовой ввод»), the card of the last phrase and the rows of
/// «Требует внимания» as Pastel's cards — the system `List` stays under them for the swipes, VoiceOver and the scroll to
/// the card's end. At the bottom, over the tab bar, the composer of the board «Главная»: a pill field with its send
/// button and the round microphone, with the quick chips over it (#655). The screen is the capture sheet over the tabs
/// (#655): it opens from the field «Записать…» with the keyboard, from the microphone and the Action Button listening.
struct CaptureScreen<Bar: View>: View {
    let voice: CaptureVoice
    let phrase: LastPhrase?
    let rows: [CaptureRow]
    /// «Отправить сейчас» under «Требует внимания» (`listOffersSendNow`).
    let listOffersSendNow: Bool
    let actions: CaptureActions
    let title: String
    /// «Закрыть» in the toolbar: set when the screen is a sheet.
    let close: (() -> Void)?
    /// The quick chips over the field (#655): a tap writes the expense at once.
    let chips: [QuickChip]
    /// The field takes the keyboard when the screen shows: the sheet opened from the field «Записать…».
    let focusesField: Bool
    @ViewBuilder let bar: () -> Bar

    @State private var text: String
    @State private var footer: String?
    /// The end of the card now: the scroll after `scrollDelay` goes to it, not to where the card ended when it moved
    /// (review of PR #661).
    @State private var phraseEnd: String?
    @State private var scrolls = 0
    /// Grows with each typed phrase the phone could not keep: the error haptic. A kept one plays through the queue's
    /// own haptics (FT-251), as voice does.
    @State private var failures = 0
    @FocusState private var fieldFocused: Bool
    @Environment(\.openURL) private var openURL

    /// Long enough for the focus to come back and the list to insert the card's new rows, short enough to read as one
    /// movement.
    private static var scrollDelay: Duration { .milliseconds(250) }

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
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                list
                    // Typed with Return, the field keeps the keyboard up, and the card under it would hide behind
                    // it: as the phrase moves on — new, «Отправляю…», «Записал» — its end comes into sight over the
                    // keyboard (review of PR #171). Voice or no keyboard — the list stays where it is.
                    .onChange(of: phrase.map { LastPhraseSection.end(of: $0) }, initial: true) { _, end in phraseEnd = end }
                    .onChange(of: phrase?.progress) { scrolls += 1 }
                    // Checked after a moment: Return takes the focus off the field, and `save()` gives it back only
                    // once the phrase is on the phone — right when the card changes. By then the list has also laid
                    // the new rows out; in the same update the row was not there yet. A newer change starts the wait
                    // again, and the end is read when it is over
                    .task(id: scrolls) {
                        guard scrolls > 0 else { return }
                        try? await Task.sleep(for: Self.scrollDelay)
                        guard !Task.isCancelled, fieldFocused, let end = phraseEnd else { return }
                        withAnimation(.smooth) {
                            proxy.scrollTo(end, anchor: .bottom)
                        }
                    }
            }
            .captureBottomBar { bottom }
            .navigationTitle(title)
            .sensoryFeedback(.error, trigger: failures)
            .toolbar {
                if let close {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Закрыть", action: close)
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    SettingsButton(action: actions.openSettings)
                }
            }
            .task {
                // The sheet opened from the field: the keyboard comes up with it
                if focusesField { fieldFocused = true }
            }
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

    /// Over the field: the bar of «Записи», what a swipe or the field could not do, the chips, the composer.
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

    private var list: some View {
        List {
            Section {
                CaptureVoiceHeader(voice: voice, cancel: actions.cancelVoice)
                    .listRowBackground(Color.clear)
                    // The text of the cards and the sections' headers starts at the row's margin: the prompt too
                    // (review of PR #661 — with 4 pt it stood 16 pt left of them)
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
            }
            if let problem = voice.problem {
                Section {
                    CaptureProblemView(problem: problem) {
                        if let settings = URL(string: UIApplication.openSettingsURLString) {
                            openURL(settings)
                        }
                    }
                    .cardRow()
                }
            }
            if let phrase {
                LastPhraseSection(
                    phrase: phrase,
                    open: actions.open,
                    openSettings: actions.openSettings,
                    sendNow: sendNow,
                    retry: retry,
                    delete: actions.deleteFromCard,
                    act: actions.actOnCard
                )
            }
            if !rows.isEmpty {
                attentionSection
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(.compact)
        // Pastel's grey under the cards (`bg`), in both themes, as on «Записи»
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .scrollDismissesKeyboard(.interactively)
        .motion(.smooth, value: rows.map(\.id))
    }

    /// Waiting, sending, refused, «не нашёл операцию»: what is not in «Записи», the card's phrase left out.
    private var attentionSection: some View {
        Section {
            ForEach(rows) { row in
                CaptureRowView(row: row, retry: retry, remove: removeStuck)
                    .listRowBackground(PastelColor.card.color)
                    .listRowSeparator(.hidden)
                    .swipeActions {
                        if row.canDelete {
                            Button(role: .destructive) {
                                Task {
                                    let note = await actions.remove(row.id)
                                    showFooter(note, said: CaptureRow.deleteSpeech(note: note))
                                }
                            } label: {
                                Label("Удалить", systemImage: "trash")
                            }
                            // Red, as «Удалить» on «Записи»: the screen's black-or-white tint would make it white on
                            // white in the dark theme
                            .tint(.red)
                        }
                        if row.canDismiss {
                            Button {
                                Task {
                                    let footer = await actions.dismiss(row.id)
                                    showFooter(footer, said: footer)
                                }
                            } label: {
                                Label("Убрать", systemImage: "xmark")
                            }
                            .tint(Color(uiColor: .systemGray))
                        }
                    }
            }
            if listOffersSendNow {
                Button("Отправить сейчас", action: sendNow)
                    .buttonStyle(.pastelSecondary)
                    .listRowBackground(PastelColor.card.color)
                    .listRowSeparator(.hidden)
            }
        } header: {
            CaptureSectionHeader(title: "Требует внимания")
        }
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

    /// What a swipe on «Требует внимания» could not do or asks to check, or what a typed phrase could not do (#543),
    /// over the field; VoiceOver hears `words` (#346), each time — the same note after the next swipe is said again.
    /// «Удалить» says the footer's words or the card's «Удалено с телефона» (`CaptureRow.deleteSpeech`); «Убрать» only
    /// the footer — done, nothing said: the row goes, as it does for the eye. Not held for the microphone, unlike the
    /// card: the swipe and the typing are the user's own action, and VoiceOver speaks while they reach it anyway.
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
                // VoiceOver hears the words over the field, as after a swipe (#346, #543): the footer alone is not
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

/// A section's title in Pastel: `type-section`, `ink`, not the system's small capitals.
struct CaptureSectionHeader: View {
    let title: String

    var body: some View {
        Text(title)
            .font(.headline.weight(.heavy))
            .foregroundStyle(PastelColor.ink.color)
            .textCase(nil)
            .accessibilityAddTraits(.isHeader)
    }
}

extension CaptureRow {
    /// «Отправить сейчас» under «Требует внимания»: something waits, the card does not offer it already, and sending
    /// may go — after a refused token only new settings send again.
    static func listOffersSendNow(_ rows: [CaptureRow], cardOffers: Bool, configured: Bool, tokenRefused: Bool) -> Bool {
        !cardOffers && rows.contains { $0.kind == .waiting } && configured && !tokenRefused
    }
}
