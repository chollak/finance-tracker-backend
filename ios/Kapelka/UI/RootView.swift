import SwiftUI

/// The tabs «Главная» (#482), «Записать» and «Записи» with the settings sheet over them (FT-220). «Записать трату» from
/// the Action Button opens «Записать» and listens, whichever tab was open.
struct RootView: View {
    let model: AppModel

    @State private var navigation = AppNavigation()
    /// The sign-in over the history from the copy (#499).
    @State private var showsSignIn = false
    /// «Сверка по выписке» over the tabs (#628): a new flow each time it opens.
    @State private var statement: StatementFlow?
    /// Receipts and statements shared to Kapelka («Открыть в Kapelka», #629) before the sign-in: opened once signed in.
    @State private var sharedFiles: [URL] = []
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        @Bindable var navigation = navigation
        TabView(selection: $navigation.tab) {
            homeTab
                .tabItem { Label("Главная", systemImage: "house") }
                .tag(AppNavigation.Tab.home)
            CaptureView(model: model, openSettings: openSettings, open: navigation.open)
                .tabItem { Label("Записать", systemImage: "mic") }
                .tag(AppNavigation.Tab.capture)
            recordsTab
                .tabItem { Label("Записи", systemImage: "list.bullet") }
                .tag(AppNavigation.Tab.records)
        }
        .tint(.primary)
        .playsHaptics(of: model.services.feedback)
        .sheet(isPresented: $navigation.showsSettings) {
            SettingsView(model: model)
        }
        .onAppear {
            navigation.appeared(isConfigured: model.isConfigured, isSignedIn: model.auth.isSignedIn)
            screenChanged()
        }
        .onChange(of: navigation.listenPending) { screenChanged() }
        .onChange(of: navigation.openPending) { screenChanged() }
        .onChange(of: scenePhase) { screenChanged() }
        // A press while the settings were open listens once they close; new settings refresh the list
        .onChange(of: navigation.showsSettings) { screenChanged() }
        .onChange(of: navigation.tab) { screenChanged() }
        // Signed in: the list is read with the new session (#454); the waiting edits go (`OfflineCopy.afterSignIn`)
        .onChange(of: model.auth.isSignedIn) {
            showsSignIn = false
            if model.auth.isSignedIn, navigation.recordsOnScreen(scenePhase: scenePhase) {
                model.records.startRefresh()
            }
            screenChanged()
        }
        // VoiceOver hears each bar once, whichever tab shows it (FT-252); «Вернуть» on its way is not news
        .onChange(of: model.records.notice?.id) {
            guard let notice = model.records.notice, notice.undo?.isRestoring != true else { return }
            AccessibilityNotification.Announcement(notice.text).post()
        }
        .modifier(LastPhraseAnnouncements(model: model))
        // «Поделиться» → «Kapelka» in a bank's app: the file is a copy in the app's Inbox (#629)
        .onOpenURL { url in
            guard url.isFileURL else { return }
            sharedFiles.append(url)
            openSharedFiles()
        }
        .onChange(of: model.auth.isSignedIn) { openSharedFiles() }
    }

    /// The shared files in «Сверка по выписке» over Home — the flow open already takes them as more files, one at «Готово»
    /// gives way to a new one. Without the sign-in they wait: Home asks for it. The flow removes each copy once read;
    /// without a flow to read them they go at once, and a sign-in that never comes leaves them to the next launch's sweep.
    private func openSharedFiles() {
        guard !sharedFiles.isEmpty else { return }
        navigation.tab = .home
        guard model.auth.isSignedIn else { return }
        let urls = sharedFiles
        sharedFiles = []
        guard let flow = statement.flatMap({ $0.takesFiles ? $0 : nil }) ?? model.makeStatementFlow() else {
            SharedInbox.app.remove(urls)
            return
        }
        statement = flow
        Task { await flow.add(urls) }
    }

    /// «Главная» counts from the copy, which comes with the session of the sign-in through the bot (#482).
    @ViewBuilder private var homeTab: some View {
        if model.auth.isSignedIn {
            HomeView(
                model: model,
                openSettings: openSettings,
                openRecords: { navigation.tab = .records },
                openCapture: { navigation.tab = .capture },
                openStatement: model.services.statements == nil ? nil : { statement = model.makeStatementFlow() }
            )
            .fullScreenCover(isPresented: Binding(get: { statement != nil }, set: { if !$0 { statement = nil } })) {
                if let statement {
                    StatementFlowView(flow: statement, accountPage: model.statementAccountPage) {
                        self.statement = nil
                    }
                }
            }
        } else {
            SignInTab(model: model, title: "Главная", openSettings: openSettings)
        }
    }

    /// «Записи» need the session of the sign-in through the bot (#454); «Записать» goes with the token and does not. A
    /// session the server closed leaves the copy on the phone: the history is read from it, with the sign-in over it
    /// (#499).
    @ViewBuilder private var recordsTab: some View {
        // `hasCopy` only while signed out: the tabs are not drawn again with the copy's reads (#658)
        let signedIn = model.auth.isSignedIn
        switch RecordsTab.content(isSignedIn: signedIn, hasCopy: !signedIn && model.records.hasCopy) {
        case .records:
            RecordsView(list: model.records, openSettings: openSettings)
        case .signedOutCopy:
            RecordsView(list: model.records, openSettings: openSettings, signIn: { showsSignIn = true })
                .sheet(isPresented: $showsSignIn) {
                    SignInSheet(model: model)
                }
        case .signIn:
            SignInTab(model: model, openSettings: openSettings)
        }
    }

    private func openSettings() {
        navigation.showsSettings = true
    }

    /// A tap on a notification opens its place first; the first press listens, a press while listening ends the
    /// phrase. The record a tap names waits for the refresh started here: it may have come with it (FT-254).
    private func screenChanged() {
        let record = navigation.takeOpenRequest()
        if navigation.takeListenRequest(sceneActive: scenePhase == .active) {
            model.commandPressed(runs: navigation.takeListenRuns())
        }
        // Signed out too: the copy on the phone is read without a session (#499); the synchronisation waits for it
        let recordsOnScreen = navigation.recordsOnScreen(scenePhase: scenePhase)
        if model.records.setOnScreen(recordsOnScreen) {
            model.records.startRefresh()
        }
        if let record {
            model.records.reveal(record)
        }
    }
}

/// VoiceOver hears what became of the phrase, whichever tab is open — on screen, as the haptic (#285); and what the
/// card's «Удалить с телефона» did (#346). A modifier of its own: the card changes with each state of the queue and the
/// microphone, and the tabs need not be built again for it.
private struct LastPhraseAnnouncements: ViewModifier {
    let model: AppModel

    @State private var speech = LastPhraseSpeech()
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            // The new value itself: the card is not worked out a second time for the handler (#652)
            .onChange(of: model.lastPhrase, initial: true) { _, phrase in phraseChanged(phrase) }
            .onChange(of: model.voice.phase) { phraseChanged(model.lastPhrase) }
            // Locked mid-phrase: what waited for the microphone is not said on return (`LastPhraseSpeech`)
            .onChange(of: scenePhase) {
                if scenePhase == .background {
                    speech.appLeftScreen()
                }
            }
    }

    /// Off screen a notification says it (FT-253): what came meanwhile is not said on return.
    private func phraseChanged(_ phrase: LastPhrase?) {
        let words = speech.news(phrase, voice: model.voice.phase)
        guard let words, scenePhase == .active else { return }
        AccessibilityNotification.Announcement(words).post()
    }
}

/// The gear of both tabs.
struct SettingsButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label("Настройки", systemImage: "gearshape")
        }
    }
}
