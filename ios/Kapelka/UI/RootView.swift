import SwiftUI

/// The tabs «Главная» (#482), «Записи» and «Обзор» (#814) with the field «Записать…» over the tab bar, the capture
/// sheet it opens and the settings sheet (FT-220, #655). «Записать трату» from the Action Button opens the capture
/// sheet listening, whichever tab is open.
struct RootView: View {
    let model: AppModel

    @State private var navigation = AppNavigation()
    /// Home's summary and the goals, one of each for «Главная» and «Обзор» (#814).
    @State private var tabs = TabModels()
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
                .captureAccessoryBeforeIOS26 { accessory }
                .tabItem { Label("Главная", systemImage: "house") }
                .tag(AppNavigation.Tab.home)
            recordsTab
                .captureAccessoryBeforeIOS26 { accessory }
                .tabItem { Label("Записи", systemImage: "list.bullet") }
                .tag(AppNavigation.Tab.records)
            analyticsTab
                .captureAccessoryBeforeIOS26 { accessory }
                .tabItem { Label("Обзор", systemImage: "chart.bar") }
                .tag(AppNavigation.Tab.analytics)
        }
        .captureAccessory { accessory }
        .tint(.primary)
        // «Сверка по выписке» over the tabs (#628): from the header of «Записи» (#815) and from a shared file
        .fullScreenCover(isPresented: Binding(get: { statement != nil }, set: { if !$0 { statement = nil } })) {
            if let statement {
                StatementFlowView(flow: statement) {
                    self.statement = nil
                }
            }
        }
        .playsHaptics(of: model.services.feedback)
        // «Записать» is a screen of its own (#908): it fades in over the tabs instead of sliding up as a sheet — the
        // system's slide is off, `CaptureCover` draws its own
        .fullScreenCover(isPresented: $navigation.showsCapture, onDismiss: navigation.captureDismissed) {
            CaptureCover(model: model, navigation: navigation)
        }
        .transaction(value: navigation.showsCapture) { $0.disablesAnimations = true }
        .sheet(isPresented: $navigation.showsSettings) {
            SettingsView(model: model)
        }
        .onAppear {
            // The window of the cover and the lock over everything, sheets included (#834)
            PrivacyShield.shared.install(lock: AppLock.shared)
            // With an address — built in (#939) or typed — the sign-in on Home is the first step, not the settings
            navigation.appeared(
                isConfigured: model.isConfigured || model.services.settings.address != nil,
                isSignedIn: model.auth.isSignedIn
            )
            screenChanged()
        }
        .onChange(of: navigation.listenPending) { screenChanged() }
        .onChange(of: navigation.openPending) { screenChanged() }
        .onChange(of: scenePhase) { screenChanged() }
        // A press while the settings were open listens once they close, a sheet asked for meanwhile opens; new
        // settings refresh the list
        .onChange(of: navigation.showsSettings) {
            if !navigation.showsSettings {
                navigation.settingsDismissed()
            }
            screenChanged()
        }
        .onChange(of: navigation.tab) { screenChanged() }
        // Signed in: the list is read with the new session (#454); the waiting edits go (`OfflineCopy.afterSignIn`)
        .onChange(of: model.auth.isSignedIn) {
            showsSignIn = false
            Task { await model.signInChanged() }
            if model.auth.isSignedIn, navigation.recordsOnScreen(scenePhase: scenePhase) {
                model.records.startRefresh()
            }
            screenChanged()
        }
        .modifier(RecordsNoticeAnnouncements(list: model.records))
        .modifier(LastPhraseAnnouncements(model: model))
        // «Поделиться» → «Kapelka» in a bank's app: the file is a copy in the app's Inbox (#629)
        .onOpenURL { url in
            // The widget and the Control Center button (roadmap №1): «kapelka://record» listens as the Action Button
            // does, «kapelka://write» opens «Записать» with the keyboard
            if url.scheme == "kapelka" {
                switch url.host() {
                case "record":
                    Task { await RecordExpenseIntent.ask(journal: model.services.journal, request: .shared) }
                case "write":
                    navigation.openCapture(.keyboard)
                default:
                    break
                }
                return
            }
            guard url.isFileURL else { return }
            sharedFiles.append(url)
            openSharedFiles()
        }
        .onChange(of: model.auth.isSignedIn) { openSharedFiles() }
        // «Новая категория» of the record card and of the statement's sheet (#711)
        .environment(\.addCategory, { [model] in await model.addCategory($0) })
    }

    /// The field «Записать…» with its microphone, the same on every tab.
    private var accessory: some View {
        CaptureAccessory(
            voice: model.voice,
            openField: { navigation.openCapture(.keyboard) },
            toggleVoice: {
                let starts = model.voice.phase == .idle
                model.voice.toggle()
                // Listening shows its words over the field of «Записать»; ending a phrase needs no screen
                if starts {
                    navigation.openCapture(.voice)
                }
            }
        )
    }

    /// The shared files in «Сверка по выписке» over the tabs — the flow open already takes them as more files, one at «Готово»
    /// gives way to a new one. Without the sign-in they wait: Home asks for it. The flow removes each copy once read;
    /// without a flow to read them they go at once, and a sign-in that never comes leaves them to the next launch's sweep.
    private func openSharedFiles() {
        guard !sharedFiles.isEmpty else { return }
        navigation.tab = .home
        navigation.showsCapture = false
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
                home: tabs.home(model),
                openSettings: openSettings,
                openRecords: { navigation.tab = .records },
                openCapture: { navigation.openCapture(.look) },
                openAnalytics: { navigation.openAnalytics($0) },
                openStatement: openStatement
            )
        } else {
            SignInTab(model: model, title: "Главная", openSettings: openSettings)
        }
    }

    /// «Обзор» (#656, #814) counts from the copy, which comes with the session of the sign-in through the bot.
    @ViewBuilder private var analyticsTab: some View {
        if model.auth.isSignedIn {
            AnalyticsView(
                model: model,
                home: tabs.home(model),
                goals: tabs.goals(model),
                request: navigation.analyticsRequest,
                openSettings: openSettings,
                openCapture: { navigation.openCapture(.keyboard) }
            )
        } else {
            SignInTab(model: model, title: "Обзор", openSettings: openSettings)
        }
    }

    /// «Записи» need the session of the sign-in through the bot (#454); the field over the tabs goes with the token and
    /// does not. A session the server closed leaves the copy on the phone: the history is read from it, with the
    /// sign-in over it (#499).
    @ViewBuilder private var recordsTab: some View {
        // `hasCopy` only while signed out: the tabs are not drawn again with the copy's reads (#658)
        let signedIn = model.auth.isSignedIn
        switch RecordsTab.content(isSignedIn: signedIn, hasCopy: !signedIn && model.records.hasCopy) {
        case .records:
            RecordsView(list: model.records, openSettings: openSettings, openStatement: openStatement)
        case .signedOutCopy:
            RecordsView(list: model.records, openSettings: openSettings, signIn: { showsSignIn = true })
                .sheet(isPresented: $showsSignIn) {
                    SignInSheet(model: model)
                }
        case .signIn:
            SignInTab(model: model, openSettings: openSettings)
        }
    }

    /// «Сверка по выписке» from «Записи»; `nil` without the server's statements.
    private var openStatement: (() -> Void)? {
        model.services.statements == nil ? nil : { statement = model.makeStatementFlow() }
    }

    private func openSettings() {
        navigation.openSettings()
    }

    /// A tap on a notification opens its place first; the first press listens, a press while listening ends the
    /// phrase. The record a tap names waits for the refresh started here: it may have come with it (FT-254).
    private func screenChanged() {
        let record = navigation.takeOpenRequest()
        // The weekly reminder (#897): signed out, the statement cannot be read, and Home asks for the sign-in
        if navigation.takeStatementRequest(), model.auth.isSignedIn, statement == nil, let openStatement {
            openStatement()
        }
        if navigation.takeListenRequest(sceneActive: scenePhase == .active) {
            model.commandPressed(runs: navigation.takeListenRuns())
        }
        // Signed out too: the copy on the phone is read without a session (#499); the synchronisation waits for it
        model.screenChanged(recordsOnScreen: navigation.recordsOnScreen(scenePhase: scenePhase))
        if let record {
            model.records.reveal(record)
        }
    }
}

/// «Записать» over the tabs (#655, #908): `CaptureView` with «Закрыть», the whole screen. It fades in and settles from
/// slightly smaller, and fades out on «Закрыть» before it goes; without motion — at once.
private struct CaptureCover: View {
    let model: AppModel
    @Bindable var navigation: AppNavigation

    @State private var shown = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        CaptureView(
            model: model,
            openSettings: navigation.openSettings,
            open: navigation.open,
            close: close,
            focusesField: navigation.captureStart == .keyboard
        )
        .opacity(shown ? 1 : 0)
        .scaleEffect(shown || reduceMotion ? 1 : 0.96, anchor: .bottom)
        .presentationBackground(.clear)
        .onAppear {
            guard !reduceMotion else {
                shown = true
                return
            }
            withAnimation(.smooth(duration: 0.28)) { shown = true }
        }
    }

    private func close() {
        let gone = {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { navigation.showsCapture = false }
        }
        guard !reduceMotion else { return gone() }
        withAnimation(.smooth(duration: 0.2)) {
            shown = false
        } completion: {
            gone()
        }
    }
}

/// VoiceOver hears each bar of «Записи» once, whichever tab or sheet shows it (FT-252); «Вернуть» and «Отменить» on
/// their way are not news. A modifier of its own (finding of PR #667): each «Удалено» redraws this modifier, not the
/// root with its tabs.
private struct RecordsNoticeAnnouncements: ViewModifier {
    let list: RecordsList

    func body(content: Content) -> some View {
        content
            .onChange(of: list.notice?.id) {
                guard let notice = list.notice, notice.undo?.isRestoring != true, notice.written?.isUndoing != true else {
                    return
                }
                AccessibilityNotification.Announcement(notice.text).post()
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

/// The gear of both tabs and «Записать».
struct SettingsButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label("Настройки", systemImage: "gearshape")
        }
    }
}
