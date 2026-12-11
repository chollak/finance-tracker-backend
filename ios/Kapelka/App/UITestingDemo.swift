import SwiftUI

/// The app for the UI tests (#843): launched with `-uiTestingDemo` it shows its tabs on a demo copy of its own — no
/// network, nothing of the real account. Only a debug build on the simulator: a phone's build ignores the argument.
///
/// It lives apart from the real app: the copy, the queue and the journal in a folder of the temporary directory made
/// anew each launch, its own `UserDefaults` suite and Keychain services. The app's own `UserDefaults` are cleared at
/// launch, so «Проверить», the lock and the notices start as on a new phone. A demo session and token make it signed
/// in and configured; every request fails as without a connection.
enum UITestingDemo {
    static let argument = "-uiTestingDemo"

    /// `-uiTestingDark`: the demo in the dark theme whatever the simulator's (#948).
    static let darkArgument = "-uiTestingDark"

    static var colorScheme: ColorScheme? {
        isActive && ProcessInfo.processInfo.arguments.contains(darkArgument) ? .dark : nil
    }

    static var isActive: Bool {
        #if DEBUG && targetEnvironment(simulator)
        ProcessInfo.processInfo.arguments.contains(argument)
        #else
        false
        #endif
    }

    #if DEBUG && targetEnvironment(simulator)
    private static let account = "demo"
    private static let defaultsSuite = "kapelka.ui-demo"

    /// Before anything reads `UserDefaults`: the app's own start empty, as on a new phone.
    static func prepare() {
        if let domain = Bundle.main.bundleIdentifier {
            UserDefaults.standard.removePersistentDomain(forName: domain)
        }
        UserDefaults().removePersistentDomain(forName: defaultsSuite)
    }

    static func services() -> AppServices {
        let folder = URL.temporaryDirectory.appending(path: "kapelka-ui-demo")
        try? FileManager.default.removeItem(at: folder)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let defaults = UserDefaults(suiteName: defaultsSuite) ?? .standard
        let settings = SettingsStore(
            defaults: defaults,
            tokens: KeychainTokenStore(service: "kapelka.ui-demo.capture-token"),
            signatureExpires: nil
        )
        // The settings sheet opens by itself without an address and a token: the demo has both, never used
        try? settings.save(address: "kapelka-demo.example.invalid", token: "ui-demo-token")
        let keychain = SessionKeychain(service: "kapelka.ui-demo.session")
        try? keychain.save("ui-demo-session", as: .session)
        try? keychain.saveAccount(account)
        let cards = CardAccountStore(defaults: defaults)
        let transport = OfflineTransport()
        let signIn = SignInClient(address: { settings.address }, transport: transport, keychain: keychain)
        let access: @Sendable () -> RecordsAccess? = {
            settings.address.map { RecordsAccess(baseURL: $0, session: signIn.session, account: signIn.account) }
        }
        let store = LocalStore(fileURL: folder.appending(path: "store.sqlite"))
        let sync = CopySync(store: store, client: SyncClient(configuration: access, transport: transport))
        let queue = CaptureQueue(
            store: CaptureFileStore(fileURL: folder.appending(path: "captures.json")),
            sender: CaptureClient(configuration: { settings.configuration() }, transport: transport),
            operations: OperationClient(configuration: access, transport: transport),
            hooks: OfflineCopy.hooks(store: store, sync: { await sync.sync() })
        )
        var copy = OfflineCopy(store: store, queue: queue, sync: sync, numbers: DefaultsBalanceCheckMemory(defaults: defaults))
        copy.cards = cards
        let origin = ContinuousClock.now
        let journal = CommandJournal(
            storage: JournalFile(fileURL: folder.appending(path: "commands.jsonl")),
            uptime: { origin.duration(to: .now) }
        )
        let background = BackgroundSend(queue: queue, scheduler: NoRefreshes(), hasSession: { signIn.session != nil })
        // The screens watch the copy: the page comes a moment after the first frame and they read it then
        Task { try? await store.apply(DemoCopy.page(now: Date()), owner: account, generation: 0, at: Date()) }
        return AppServices(
            settings: settings,
            cards: cards,
            queue: queue,
            autoSender: AutoSender(watcher: NoPathChanges(), queue: queue),
            background: background,
            health: HealthCheck(transport: transport),
            payments: PaymentRecorder(
                queue: queue, cards: cards, send: {}, isConfigured: { true }, notify: { _ in }, journal: journal
            ),
            sendQueue: SendQueueCommand(queue: queue, send: {}, isConfigured: { true }, journal: journal),
            journal: journal,
            accounts: RecordsClient(configuration: access, transport: transport),
            feedback: FeedbackEntry(),
            signIn: signIn,
            sessionEnds: SessionEnds(),
            copy: copy,
            balanceCheck: DefaultsBalanceCheckMemory(defaults: defaults),
            reviewSeen: DefaultsReviewMemory(defaults: defaults),
            statementCards: StatementCardMemory(defaults: defaults)
        )
    }
    #endif
}

#if DEBUG && targetEnvironment(simulator)
/// Every request of the demo fails as without a connection.
private struct OfflineTransport: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        throw URLError(.notConnectedToInternet)
    }
}

private struct NoPathChanges: PathWatching {
    func start(onChange: @escaping @Sendable (Bool) -> Void) {}
}

private struct NoRefreshes: RefreshScheduling {
    func submit(identifier: String, earliestBeginDate: Date) throws {}
    func cancel(identifier: String) {}
}

#endif
