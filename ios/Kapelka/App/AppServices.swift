import Foundation

/// Everything the app runs on, built once at launch and shared by the screen and the background refresh.
struct AppServices: Sendable {
    let settings: SettingsStore
    let cards: CardAccountStore
    let queue: CaptureQueue
    let autoSender: AutoSender
    let background: BackgroundSend
    let health: HealthCheck
    let payments: PaymentRecorder
    /// «Отправить очередь» (`SendQueueIntent`).
    let sendQueue: SendQueueCommand
    /// What each run of the three commands did, on the phone only (#241).
    let journal: CommandJournal
    /// The accounts for «Карты → счета» of the settings (#415): the one records route still read from the server.
    let accounts: RecordsClient
    /// The one entry for what the phone answers (FT-251): each pass of the queue, from the screen and the commands
    /// alike, and the screen's own events — a haptic on screen, the notifications off it (FT-253).
    let feedback: FeedbackEntry
    /// The sign-in through the bot (#454): its session opens the records routes; the queue keeps the token.
    let signIn: SignInClient
    /// The records client found the session ended (401): the screen shows the sign-in.
    let sessionEnds: SessionEnds
    /// The copy of the user's data on the phone, its synchronisation and the edits without a connection (#481).
    let copy: OfflineCopy
    /// Whether Home shows the server's numbers of `checks` instead of its own: the copy did not match them (#482).
    /// A `var` with a default, so the tests' services need not name it.
    var balanceCheck: any BalanceCheckMemory = DefaultsBalanceCheckMemory()
    /// What «Проверить» of Home took away on this phone (#657).
    var reviewSeen: any ReviewMemory = DefaultsReviewMemory()
    /// «Сверка по выписке» (#628): `parse`, `review` and `commit` with the session of the sign-in; `nil` in the tests'
    /// services, which do not open it.
    var statements: StatementClient?
    /// «Сверить остаток» (#640): the adjustment with the session of the sign-in; `nil` in the tests' services.
    var balance: BalanceClient?
    /// Which account each card of a statement goes to, by its last four digits (#628).
    var statementCards = StatementCardMemory()
    /// «Скачать все записи» (#787): the server's CSV with the session of the sign-in; `nil` in the tests' services.
    var export: RecordsExportClient?
    /// Crashes and hangs MetricKit hands over, to the server's error tracker (#747); `nil` in the tests' services.
    var crashReports: ClientErrorClient?

    /// One per process: the screen, the background refresh and the App Shortcuts share the queue, so two of them
    /// never send at once. «Записать оплату» runs here too, the app not opened.
    /// With `-uiTestingDemo` on the simulator — the demo's, apart from the real account (#843).
    static let shared: AppServices = {
        #if DEBUG && targetEnvironment(simulator)
        if UITestingDemo.isActive { return UITestingDemo.services() }
        #endif
        return live()
    }()

    private static func live() -> AppServices {
        tidyAfterLaunch()
        let journal = CommandJournal.live()
        // Without a token the queue goes with the sign-in's session (#939): a new person types nothing
        let settings = SettingsStore(session: { try? SessionKeychain.app.read(.session) })
        let cards = CardAccountStore()
        // Every request with its own X-Request-Id; a 5xx keeps it for the card (#799)
        let transport = RequestIdTransport(inner: URLSessionTransport.shared)
        let center = SystemNoticeCenter()
        let feedback = FeedbackEntry(notices: BackgroundNotices(center: center, memory: NoticeMemory()))
        let later = Later<OfflineCopy>()
        // «Выйти» takes the copy and the session's operations (#481); the queue's phrases and the token stay. A
        // sign-in of another account erases the copy of the one before, then the copy loads
        let signIn = SignInClient(
            address: { settings.address },
            transport: transport,
            keychain: .app,
            forgotten: {
                await later.value?.signedOut()
                // Receipts that waited for a connection are the account's (#647)
                WaitingReceipts.app.removeAll()
            },
            signedIn: { account in
                guard let copy = later.value else { return }
                await copy.signedIn(as: account)
                Task { await copy.afterSignIn() }
            }
        )
        let sessionEnds = SessionEnds()
        // Only the session the request went with: a newer sign-in stays (#467). The copy stays too (#481)
        let sessionEnded: @Sendable (String) async -> Void = { sent in
            if signIn.forget(ifStill: sent) {
                sessionEnds.ended()
            }
        }
        let access: @Sendable () -> RecordsAccess? = {
            settings.address.map { RecordsAccess(baseURL: $0, session: signIn.session, account: signIn.account) }
        }
        let store = LocalStore.inApplicationSupport
        let reconciler = Later<BalanceReconciler>()
        let sync = CopySync(
            store: store,
            client: SyncClient(configuration: access, transport: transport, signedOut: sessionEnded),
            accountChanged: { account in
                await later.value?.accountChanged(to: account)
            },
            // The copy's sums against the server's (#482): it may load the copy anew once a day
            synced: { _ = await reconciler.value?.check() }
        )
        let balanceCheck = DefaultsBalanceCheckMemory()
        reconciler.set(BalanceReconciler(
            store: store,
            resync: { await sync.resync() },
            journal: journal,
            memory: balanceCheck
        ))
        let queue = CaptureQueue(
            store: .inApplicationSupport,
            sender: CaptureClient(
                configuration: { settings.configuration() },
                transport: transport,
                accountName: { cards.account(for: $0) }
            ),
            onPass: { await feedback.queuePassed($0) },
            operations: OperationClient(configuration: access, transport: transport, signedOut: sessionEnded),
            hooks: OfflineCopy.hooks(store: store, sync: { await sync.sync() })
        )
        var copy = OfflineCopy(store: store, queue: queue, sync: sync, numbers: balanceCheck)
        copy.cards = cards
        later.set(copy)
        let background = BackgroundSend(
            queue: queue,
            scheduler: SystemRefreshScheduler(),
            sync: { await sync.sync() },
            hasSession: { signIn.session != nil }
        )
        return AppServices(
            settings: settings,
            cards: cards,
            queue: queue,
            autoSender: AutoSender(watcher: NetworkPathWatcher(), queue: queue, onConnected: { await sync.sync() }),
            background: background,
            health: HealthCheck(transport: transport),
            payments: PaymentRecorder(
                queue: queue,
                cards: cards,
                send: { await background.run() },
                isConfigured: { settings.configuration() != nil },
                notify: { await center.add($0) },
                journal: journal
            ),
            sendQueue: SendQueueCommand(
                queue: queue,
                // It answers with its dialog: what it sends posts no notification (FT-253)
                send: { await feedback.quietly { await background.run() } },
                isConfigured: { settings.configuration() != nil },
                journal: journal
            ),
            journal: journal,
            accounts: RecordsClient(configuration: access, transport: transport, signedOut: sessionEnded),
            feedback: feedback,
            signIn: signIn,
            sessionEnds: sessionEnds,
            copy: copy,
            balanceCheck: balanceCheck,
            statements: StatementClient(configuration: access, transport: transport, signedOut: sessionEnded),
            balance: BalanceClient(configuration: access, transport: transport, signedOut: sessionEnded),
            export: RecordsExportClient(configuration: access, transport: transport, signedOut: sessionEnded),
            crashReports: ClientErrorClient(configuration: access, transport: transport)
        )
    }

    /// The file work of a launch, off the main thread (#659): the first frame waits for none of it. The old records page
    /// and the shared copies go a moment later — nothing reads them; a copy shared just now is younger than
    /// `SharedInbox.launchGrace` and stays. The signature's date is read here once, before the first request asks.
    private static func tidyAfterLaunch() {
        Task.detached(priority: .utility) {
            LegacyFiles.removeRecordsCache()
            // Receipts and statements shared by an earlier run and never read: their names and cards are not kept (#629)
            SharedInbox.app.sweep()
            _ = AppSignature.current
        }
    }
}
