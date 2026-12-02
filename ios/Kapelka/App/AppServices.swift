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
    /// The server's records for «Записи», with the queue's address and token (FT-219, FT-220).
    let records: RecordsFeed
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

    /// One per process: the screen, the background refresh and the App Shortcuts share the queue, so two of them
    /// never send at once. «Записать оплату» runs here too, the app not opened.
    static let shared = live()

    private static func live() -> AppServices {
        let journal = CommandJournal.live()
        let settings = SettingsStore()
        let cards = CardAccountStore()
        let transport = URLSessionTransport.shared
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
                RecordsCacheFile.inApplicationSupport.delete()
                await later.value?.signedOut()
            },
            signedIn: { account in
                guard let copy = later.value else { return }
                if await copy.signedIn(as: account) {
                    RecordsCacheFile.inApplicationSupport.delete()
                }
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
                RecordsCacheFile.inApplicationSupport.delete()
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
        let copy = OfflineCopy(store: store, queue: queue, sync: sync)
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
            records: RecordsFeed(
                client: RecordsClient(configuration: access, transport: transport, signedOut: sessionEnded),
                cache: .inApplicationSupport
            ),
            feedback: feedback,
            signIn: signIn,
            sessionEnds: sessionEnds,
            copy: copy,
            balanceCheck: balanceCheck
        )
    }
}
