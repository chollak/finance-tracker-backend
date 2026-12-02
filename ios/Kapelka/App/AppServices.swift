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
        // The copy of «Записи» goes with the session (#465); the queue and the token stay
        let signIn = SignInClient(
            address: { settings.address },
            transport: transport,
            keychain: .app,
            forgotten: { RecordsCacheFile.inApplicationSupport.delete() }
        )
        let sessionEnds = SessionEnds()
        let queue = CaptureQueue(
            store: .inApplicationSupport,
            sender: CaptureClient(
                configuration: { settings.configuration() },
                transport: transport,
                accountName: { cards.account(for: $0) }
            ),
            onPass: { await feedback.queuePassed($0) }
        )
        let background = BackgroundSend(queue: queue, scheduler: SystemRefreshScheduler())
        return AppServices(
            settings: settings,
            cards: cards,
            queue: queue,
            autoSender: AutoSender(watcher: NetworkPathWatcher(), queue: queue),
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
                client: RecordsClient(
                    configuration: {
                        settings.address.map {
                            RecordsAccess(baseURL: $0, session: signIn.session, account: signIn.account)
                        }
                    },
                    transport: transport,
                    // Only the session the request went with: a newer sign-in stays (#467)
                    signedOut: { sent in
                        if signIn.forget(ifStill: sent) {
                            sessionEnds.ended()
                        }
                    }
                ),
                cache: .inApplicationSupport
            ),
            feedback: feedback,
            signIn: signIn,
            sessionEnds: sessionEnds
        )
    }
}
