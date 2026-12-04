import Foundation
import Testing
@testable import Kapelka

/// The app coming on screen (`AppModel.appBecameActive`): a session opened before #467 learns whose it is there (#475),
/// not only when the settings open — without it the copy of «Записи» is not kept.
@MainActor
@Suite("Приложение на экране", .serialized)
final class AppModelActiveTests {
    private nonisolated static let service = "kapelka.tests.app-model-active"
    private nonisolated static let tokenService = "kapelka.tests.app-model-active-token"
    private nonisolated static let defaultsSuite = "kapelka.tests.app-model-active"

    init() {
        SignInHarness(service: Self.service).clean()
    }

    deinit {
        SignInHarness(service: Self.service).clean()
        UserDefaults().removePersistentDomain(forName: Self.defaultsSuite)
    }

    @Test("вход, открытый до #467, узнаёт аккаунт, когда приложение выходит на экран (#478)")
    func learnsAccountWhenActive() async throws {
        let signIn = SignInHarness(service: Self.service, replies: [.http(200, body: SignInReply.userBody)])
        try signIn.keychain.save(SignInReply.sessionSecret, as: .session)
        let queue = try QueueHarness(settings: TestSettings(configured: false))
        let journal = try JournalHarness()
        let model = AppModel(services: try Self.services(signIn: signIn.client, queue: queue, journal: journal))
        #expect(signIn.client.account == nil)

        await model.appBecameActive()
        // Not awaited by `appBecameActive`: the queue does not wait for the server's answer
        #expect(await eventually { signIn.client.account == "597843119" })
        let request = try #require(await signIn.transport.requests.first)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path() == "/api/auth/session")
    }

    @Test("настройки читают счета через модель — и сохранённая карта сразу идёт за переименованием (#433)")
    func cardAccountsReconcileTheStore() async throws {
        let signIn = SignInHarness(service: Self.service)
        let queue = try QueueHarness(settings: TestSettings(configured: false))
        let journal = try JournalHarness()
        let settings = TestSettings()
        let transport = FakeTransport([
            .http(200, body: RecordsReply.accounts([#"{"id":"acc-card","name":"Карта TBC","currency":"UZS"}"#])),
        ])
        let accounts = RecordsClient(configuration: { settings.recordsAccess }, transport: transport, signedOut: { _ in })
        let services = try Self.services(signIn: signIn.client, queue: queue, journal: journal, accounts: accounts)
        services.cards.noticed("TBC Uzbekistan")
        try services.cards.save([CardAccount(card: "TBC Uzbekistan", account: "Карта", accountId: "acc-card")], removing: [])
        let model = AppModel(services: services)

        let read = await model.cardAccounts()

        #expect(read == .success([RecordAccount(id: "acc-card", name: "Карта TBC", currency: "UZS")]))
        #expect(services.cards.account(for: "TBC Uzbekistan") == "Карта TBC")
        #expect(await transport.requests.first?.url?.path() == "/api/accounts")
    }

    @Test("возврат на «Записи» — одна синхронизация: пока идёт обновление вкладки, приход приложения своей не начинает (#659)")
    func returnToRecordsSyncsOnce() async throws {
        let server = FakeSyncServer()
        let signIn = SignInHarness(service: Self.service)
        let queue = try QueueHarness(settings: TestSettings(configured: false))
        let journal = try JournalHarness()
        let model = AppModel(services: try Self.services(signIn: signIn.client, queue: queue, journal: journal, syncServer: server))
        let gate = Gate()
        await server.holdNext(at: gate)

        let refresh = try #require(model.screenChanged(recordsOnScreen: true))
        #expect(await eventually { await server.queries().count == 1 })
        await model.appBecameActive()

        // Its own synchronisation would join the one held: none does
        #expect(await !eventually(timeout: .milliseconds(300)) { await model.services.copy.sync.joined > 0 })
        gate.open()
        await refresh.value
        #expect(await server.queries().count == 1)
    }

    @Test("возврат из Пункта управления на открытые «Записи» — синхронизация, как до #659")
    func returnWithoutLeavingSyncs() async throws {
        let server = FakeSyncServer()
        let signIn = SignInHarness(service: Self.service)
        let queue = try QueueHarness(settings: TestSettings(configured: false))
        let journal = try JournalHarness()
        let model = AppModel(services: try Self.services(signIn: signIn.client, queue: queue, journal: journal, syncServer: server))
        let refresh = try #require(model.screenChanged(recordsOnScreen: true))
        await refresh.value
        #expect(await server.queries().count == 1)

        // inactive → active: «Записи» stayed on screen, no refresh started
        #expect(model.screenChanged(recordsOnScreen: true) == nil)
        await model.appBecameActive()

        #expect(await eventually { await server.queries().count == 2 })
    }

    @Test("приход приложения не на «Записях» — синхронизирует сам (#481)")
    func returnElsewhereSyncs() async throws {
        let server = FakeSyncServer()
        let signIn = SignInHarness(service: Self.service)
        let queue = try QueueHarness(settings: TestSettings(configured: false))
        let journal = try JournalHarness()
        let model = AppModel(services: try Self.services(signIn: signIn.client, queue: queue, journal: journal, syncServer: server))

        model.screenChanged(recordsOnScreen: false)
        await model.appBecameActive()

        #expect(await eventually { await server.queries().count == 1 })
    }

    @Test("Keychain при приходе приложения — только пока адреса и токена не видно: запуск до разблокировки (#659)")
    func configuredCaughtUpOnce() async throws {
        let tokens = KeychainTokenStore(service: Self.tokenService)
        try? tokens.delete()
        defer { try? tokens.delete() }
        let signIn = SignInHarness(service: Self.service)
        let queue = try QueueHarness(settings: TestSettings(configured: false))
        let journal = try JournalHarness()
        let services = try Self.services(signIn: signIn.client, queue: queue, journal: journal)
        let model = AppModel(services: services)
        #expect(!model.isConfigured)

        try services.settings.save(address: "kapelka-pc.example-tailnet.ts.net", token: TestSettings.token)
        await model.appBecameActive()
        #expect(model.isConfigured)

        // Known now: the next activation does not read Keychain again
        try tokens.delete()
        await model.appBecameActive()
        #expect(model.isConfigured)
    }

    /// The app's services over test doubles: no address or token, so the queue sends nothing; the sign-in is the test's.
    /// `syncServer` — the copy synchronises with it, every call a run of its own (the clock moves past the 10 s).
    private static func services(
        signIn: SignInClient,
        queue harness: QueueHarness,
        journal: JournalHarness,
        accounts: RecordsClient = RecordsClient(configuration: { nil }, transport: FakeTransport(), signedOut: { _ in }),
        syncServer: FakeSyncServer? = nil
    ) throws -> AppServices {
        let folder = try TestFolders.make()
        let defaults = try #require(UserDefaults(suiteName: defaultsSuite))
        let settings = SettingsStore(defaults: defaults, tokens: KeychainTokenStore(service: tokenService))
        let cards = CardAccountStore(defaults: defaults)
        let queue = harness.makeQueue()
        let commands = journal.makeJournal()
        let background = BackgroundSend(queue: queue, scheduler: FakeRefreshScheduler())
        return AppServices(
            settings: settings,
            cards: cards,
            queue: queue,
            autoSender: AutoSender(watcher: FakePathWatcher(), queue: queue),
            background: background,
            health: HealthCheck(transport: FakeTransport()),
            payments: PaymentRecorder(
                queue: queue,
                cards: cards,
                send: {},
                isConfigured: { false },
                notify: { _ in },
                journal: commands
            ),
            sendQueue: SendQueueCommand(queue: queue, send: {}, isConfigured: { false }, journal: commands),
            journal: commands,
            accounts: accounts,
            feedback: FeedbackEntry(),
            signIn: signIn,
            sessionEnds: SessionEnds(),
            copy: {
                let store = LocalStore(fileURL: folder.appending(path: "store.sqlite"))
                let access = TestSettings()
                let clock = TestClock()
                let sync = if let syncServer {
                    CopySync(
                        store: store,
                        client: SyncClient(configuration: { access.recordsAccess }, transport: syncServer),
                        now: {
                            clock.advance(by: CopySync.minimumInterval)
                            return clock.now
                        }
                    )
                } else {
                    CopySync(store: store, client: SyncClient(configuration: { nil }, transport: FakeTransport()))
                }
                return OfflineCopy(store: store, queue: queue, sync: sync, numbers: MemoryBalanceCheck())
            }()
        )
    }
}
