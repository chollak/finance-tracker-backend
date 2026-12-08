import Foundation

/// The app for the UI tests (#843): launched with `-uiTestingDemo` it shows its tabs on a demo copy of its own — no
/// network, nothing of the real account. Only a debug build on the simulator: a phone's build ignores the argument.
///
/// It lives apart from the real app: the copy, the queue and the journal in a folder of the temporary directory made
/// anew each launch, its own `UserDefaults` suite and Keychain services. The app's own `UserDefaults` are cleared at
/// launch, so «Проверить», the lock and the notices start as on a new phone. A demo session and token make it signed
/// in and configured; every request fails as without a connection.
enum UITestingDemo {
    static let argument = "-uiTestingDemo"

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

/// The demo's data: three accounts, five categories and a dozen records of this month and the one before, dated from
/// the day it runs so «Главная» and «Обзор» always have a month to show.
private enum DemoCopy {
    static func page(now: Date) -> SyncPage {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tashkent") ?? .current
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        func day(_ back: Int) -> String {
            formatter.string(from: calendar.date(byAdding: .day, value: -back, to: now) ?? now)
        }
        let opening = day(60)
        let accounts = [
            account("card", "Карта", kind: "card", currency: "UZS", opening: 612_000_000, on: opening, order: 0),
            account("cash", "Наличные", kind: "cash", currency: "UZS", opening: 240_000_000, on: opening, order: 1),
            account("usd", "Доллары", kind: "card", currency: "USD", opening: 9_500, on: opening, order: 2),
        ]
        let categories = [
            category("food", "Продукты", "peach"), category("taxi", "Транспорт", "sky"),
            category("cafe", "Кафе", "rose"), category("home", "Дом", "sand"),
            category("salary", "Зарплата", "mint", type: .income),
        ]
        let rows: [(String, Int, String, String, Int, Record.Kind, Bool)] = [
            ("r1", 18_640_000, "food", "Супермаркет", 0, .expense, false),
            ("r2", 2_400_000, "taxi", "Такси", 0, .expense, true),
            ("r3", 2_500_000, "cafe", "Кофе с собой", 1, .expense, false),
            ("r4", 9_800_000, "food", "Рынок", 2, .expense, false),
            ("r5", 1_629_500_000, "salary", "Аванс", 3, .income, false),
            ("r6", 4_200_000, "cafe", "Обед", 4, .expense, false),
            ("r7", 747_400_000, "home", "Аренда", 6, .expense, false),
            ("r8", 1_600_000, "taxi", "Метро", 8, .expense, false),
            ("r9", 12_300_000, "food", "Супермаркет", 20, .expense, false),
            ("r10", 3_100_000, "cafe", "Кофейня", 35, .expense, false),
        ]
        let records = rows.enumerated().map { index, row in
            let (id, amount, category, note, back, type, needsReview) = row
            let date = day(back)
            return CopyRecord(
                id: id, amountMinor: amount, type: type, semanticType: type.rawValue, needsReview: needsReview,
                description: note, date: date, merchant: nil, categoryId: category, accountId: "card", currency: "UZS",
                source: "telegram", clientId: nil, isArchived: false, createdAt: "\(date)T0\(index % 10):00:00.000Z",
                updatedAt: nil, deletedAt: nil, seq: index + 1
            )
        }
        return SyncPage(
            epoch: "ui-demo",
            cursor: records.count,
            transactions: records,
            accounts: accounts,
            categories: categories,
            settings: .object(["defaultAccountId": .string("card")]),
            usdRate: .object(["effective": .object(["rateMinor": .number(1_285_000)])])
        )
    }

    private static func account(
        _ id: String, _ name: String, kind: String, currency: String, opening: Int, on date: String, order: Int
    ) -> CopyAccount {
        CopyAccount(
            id: id, name: name, kind: kind, currency: currency, openingBalanceMinor: opening, openingDate: date,
            openingAt: nil, isHidden: false, sortOrder: order, seq: 1
        )
    }

    private static func category(_ id: String, _ name: String, _ color: String, type: Record.Kind = .expense) -> CopyCategory {
        CopyCategory(id: id, type: type, name: name, color: color, isHidden: false, isOther: false, sortOrder: 0,
                     presetKey: nil, seq: 1)
    }
}
#endif
