import Foundation
import Observation
import UIKit

/// What the screens show and do; the work itself is in `AppServices`.
@MainActor
@Observable
final class AppModel {
    let services: AppServices
    let voice: VoiceCapture
    /// The tab «Записи» (FT-220).
    let records: RecordsList
    /// The card «Последняя фраза» on the capture sheet (FT-252).
    let card: LastPhraseCard
    /// The quick chips over the field of the capture sheet (#655), counted from the copy.
    let quickChips: QuickChipsModel
    /// The sign-in through the bot (#454): «Записи» need it, «Записать» does not.
    let auth: AuthSession
    /// The journal's runs of «Записать трату», which go on with the phrase (#241).
    private let expenseRuns: ExpenseRuns
    private(set) var queueState: QueueState
    private(set) var isConfigured: Bool

    init(services: AppServices, speech: AppleSpeech = AppleSpeech()) {
        self.services = services
        let feedback = services.feedback
        let expenseRuns = ExpenseRuns(
            journal: services.journal,
            queue: services.queue,
            isConfigured: { [settings = services.settings] in settings.configuration() != nil }
        )
        self.expenseRuns = expenseRuns
        voice = VoiceCapture(
            system: speech,
            listener: speech,
            feedback: feedback.happened,
            ended: { expenseRuns.voiceEnded($0) },
            submit: { try await expenseRuns.write($0) }
        )
        // With VoiceOver on the bar of «Записи» stays until it is closed: 5 s is too short to reach «Вернуть»
        // The queue's answer explains «!» of a record sent from this phone (FT-254)
        let records = RecordsList(
            copy: services.copy,
            keepsNotices: { UIAccessibility.isVoiceOverRunning },
            feedback: feedback.happened,
            answer: { [queue = services.queue] record in await queue.state().answer(for: record) }
        )
        // After a lost answer the card names the account by its id (FT-255)
        card = LastPhraseCard(
            queue: services.queue,
            records: records,
            memory: LastPhraseMemory(),
            accounts: { [copy = services.copy] in await copy.recordAccounts() },
            // The assistant's buttons on the card (#896): as on «Спросить Kapelka», the copy brought up after
            apply: AskService.live(services.accounts, copy: services.copy).apply
        )
        self.records = records
        // An edit or «Ок» of a new payment takes it off «Проверить» of Home (#657)
        records.reviewMemory = services.reviewSeen
        // A payment's account confirmed: its Wallet card, still without one, takes it (#717)
        records.accountConfirmed = { [cards = services.cards, weak records] record, accountId in
            guard record.source == HomeReview.applePay, let clientId = record.captureClientId,
                  let card = cards.card(ofPayment: clientId),
                  let account = records?.copyAccounts.first(where: { $0.id == accountId }) else { return }
            if cards.learn(card: card, account: account) {
                records?.say("Карта «\(card)» теперь пишет на «\(account.name)»")
            }
        }
        // «Всегда в эту категорию» of the record card (roadmap №4)
        records.merchantRules = MerchantRules.live(services.accounts)
        let quickChips = QuickChipsModel(copy: services.copy)
        self.quickChips = quickChips
        // Another session — or none: «Записи» of the one before leave the screen (#467)
        auth = AuthSession(client: services.signIn, sessionChanged: { records.forget() })
        queueState = QueueState()
        // Keychain before the first frame — only these two items (#659): which tab opens and whether it asks for the
        // sign-in depend on them, and a guess would flash the wrong screen
        isConfigured = services.settings.isConfigured
        Task { [weak self, ends = services.sessionEnds.stream] in
            for await _ in ends {
                self?.auth.ended()
            }
        }
        // «Записи» read the copy again after each of its changes (#483); once at launch, so a copy left by a session
        // the server closed shows without a session (#499)
        Task { await records.watch() }
        Task { await records.reload() }
        // Ready before the sheet opens, and counted again with each change of the copy
        Task { await quickChips.watch() }
        Task { [weak self, updates = services.queue.updates] in
            var previous: QueueState?
            for await state in updates {
                // An operation added or answered, a note: the history lays them over the copy
                if previous?.operations != state.operations || previous?.notes != state.notes
                    || previous.map({ ReadyRecordsOverlay.waiting($0.captures) }) != ReadyRecordsOverlay.waiting(state.captures) {
                    Task { await self?.records.queueChanged() }
                }
                // A transfer a phrase made (#763) or a change of the assistant (#896) is on the server only — no record of
                // the answer lays it over the copy: the copy comes up to the server, so the balances show it (#927)
                if QueueEvents.changedOffCopy(previous: previous, now: state) {
                    Task { [sync = self?.services.copy.sync] in _ = await sync?.sync() }
                }
                previous = state
                self?.queueState = state
                self?.card.queueChanged(state)
            }
        }
    }

    /// The card «Последняя фраза» now: the queue's last phrase — or the one the microphone writes to the phone.
    var lastPhrase: LastPhrase? {
        let saving = voice.phase == .saving ? voice.transcript : nil
        return card.shown(configured: isConfigured, saving: saving, now: Date(), calendar: .current)
    }

    /// The queue's rows on «Записать», newest first: only what is not in «Записи», and not the card's phrase.
    func attentionRows(excluding cardPhrase: UUID?) -> [CaptureRow] {
        CaptureRow.needingAttention(
            queueState.captures,
            sendingId: queueState.sendingId,
            now: Date(),
            calendar: .current,
            excluding: cardPhrase
        )
    }

    var hasToken: Bool {
        services.settings.hasToken
    }

    /// The phrase is on disk when this returns; sending goes on by itself.
    func add(_ text: String) async throws {
        try await Self.write(text, to: services.queue)
    }

    /// A quick chip (#655): the expense goes into the queue as a ready record and shows at once — in the balances and
    /// «Записи» (`ReadyRecordsOverlay`) and on the bar «Записано» with «Отменить»; the queue sends it with a connection.
    /// `false` — it could not be kept on the phone: nothing is written, the error haptic and the bar say so.
    func writeChip(_ chip: QuickChip) async -> Bool {
        do {
            let capture = try await services.queue.addRecord(chip.record)
            // On disk now: the touch answers and sending starts before the list is read again, which takes as long
            // as the history is (#686)
            services.feedback.happened(.editSaved)
            Task { [queue = services.queue] in await queue.flush() }
            await records.wrote(capture)
            return true
        } catch {
            records.notWritten("Не сохранилось на телефоне: \(error.localizedDescription)")
            services.feedback.happened(.editFailed)
            return false
        }
    }

    /// A waiting record goes, never sent; `nil` or what to tell.
    func remove(_ id: UUID) async -> String? {
        do {
            return CaptureRow.deleteNote(try await services.queue.remove(id))
        } catch {
            return "Не удалилось: \(error.localizedDescription)"
        }
    }

    /// «Отправить ещё раз» of a record that does not go (#610): it waits again and the queue sends; `nil` or what to tell.
    func retry(_ id: UUID) async -> String? {
        do {
            guard try await services.queue.retry(id) else { return nil }
        } catch {
            return "Не отправилось: \(error.localizedDescription)"
        }
        Task { [queue = services.queue] in await queue.flush() }
        return nil
    }

    /// «Убрать» a row the server wrote nothing for; `nil` or what to tell.
    func dismiss(_ id: UUID) async -> String? {
        do {
            _ = try await services.queue.dismiss(id)
            return nil
        } catch {
            return "Не убралось: \(error.localizedDescription)"
        }
    }

    private static func write(_ text: String, to queue: CaptureQueue) async throws {
        try await queue.add(text)
        Task { await queue.flush() }
    }

    func sendNow() async {
        await services.queue.flush()
    }

    /// Signed in or out (#939): without a token the queue goes with the session, so the sign-in configures it — what
    /// waited for it goes now; signed out, it waits again.
    func signInChanged() async {
        let configured = services.settings.isConfigured
        guard configured != isConfigured else { return }
        isConfigured = configured
        guard configured else { return }
        await services.queue.settingsChanged()
        await services.queue.flush()
    }

    /// Keychain and the queue file open only after the first unlock: a launch before it is caught up here — only then
    /// (#659): a saved address and token, or a session, change after the launch only through this app, which tells the
    /// model itself. The journal marks the runs left without an end and keeps the newest of each command (#241, #243) —
    /// not while a command runs.
    func appBecameActive() async {
        if !isConfigured {
            isConfigured = services.settings.isConfigured
        }
        auth.appBecameActive()
        // Not awaited: the queue does not wait for the sign-in's answer
        Task { [auth] in await auth.learnAccount() }
        Task { [journal = services.journal] in await journal.tidy() }
        await services.queue.flush()
        // The copy comes up to the server when the app comes on screen (#481): at most once in 10 s by itself. The
        // refresh of «Записи» the return started (`screenChanged`) is that synchronisation: one run, one read of the
        // copy. Back from Control Center or a system alert «Записи» never left the screen, nothing was started — the
        // synchronisation goes from here, as before #659
        guard recordsRefresh == nil else { return }
        Task { [sync = services.copy.sync] in await sync.sync() }
    }

    /// The refresh of «Записи» `screenChanged` started, until it is over.
    @ObservationIgnored private var recordsRefresh: Task<Void, Never>?

    /// The one trigger of the refresh when the screen changes (#659): «Записи» just opened, or the app came back to
    /// them from the background — their refresh brings the copy up to the server, and `appBecameActive` starts no
    /// synchronisation of its own while it runs. Off «Записи» nothing is asked here. The refresh started, for a test.
    @discardableResult
    func screenChanged(recordsOnScreen onScreen: Bool) -> Task<Void, Never>? {
        guard records.setOnScreen(onScreen) else { return nil }
        let run = records.startRefresh()
        recordsRefresh = run
        Task { [weak self] in
            await run.value
            if self?.recordsRefresh == run {
                self?.recordsRefresh = nil
            }
        }
        return run
    }

    /// «Записать трату» taken by the screen: the first press listens, a press while listening ends the phrase. Their
    /// runs in the journal go on with the phrase (#241).
    func commandPressed(runs: [UUID]) {
        expenseRuns.pressed(runs, phase: voice.phase)
        voice.commandPressed()
    }

    /// «Журнал команд» in the settings, newest first.
    func journalRuns() async -> [JournalRun] {
        await services.journal.runs()
    }

    /// The app left the screen. What the microphone heard is written first (decision 2026-10-30), then the queue is sent
    /// within the 25 s of a background refresh (`BackgroundSend.afterLeaving`), inside the half minute iOS gives: the
    /// pass ends by itself, so its notice of what it wrote before a sleeping PC is posted (FT-253). The refresh is asked
    /// for first: should iOS still suspend the app early, what comes after does not run. Out of time, this call stops the
    /// run; another call still waiting for the queue (a new network path, the phrase's own send) may start it again, and
    /// iOS suspends the app mid-request — the record goes again later with the same `clientId`.
    func appMovedToBackground() async {
        let finishing = FinishingTime()
        let sending = Task { [voice, background = services.background] in
            await background.afterLeaving { await voice.wrapUp() }
        }
        finishing.begin { [queue = services.queue] in
            // The call waiting for the queue goes first, so it does not start the stopped run again
            sending.cancel()
            Task { await queue.cancelSending() }
        }
        await services.background.schedule()
        // `run()` asks for the next refresh itself once the pass is over
        await sending.value
        finishing.end()
    }

    /// A new sign-in screen each time the tab shows it: no state of the last sign-in carries over. Telegram opens by the
    /// bot link (`t.me` is Telegram's universal link; without Telegram — Safari).
    func makeSignInFlow() -> SignInFlow {
        SignInFlow(client: services.signIn, session: auth) { url in
            await UIApplication.shared.open(url)
        }
    }

    /// «Новая категория» (#711): added on the server, then the copy follows; the screen chooses it at once.
    func addCategory(_ category: NewCategory) async -> Result<CopyCategory, RecordsFailure> {
        do {
            let added = try await services.accounts.addCategory(category)
            Task { [sync = services.copy.sync] in await sync.sync() }
            return .success(added)
        } catch {
            return .failure(error)
        }
    }

    /// «Категории» of the settings (#714): changed on the server, then the copy follows.
    func changeCategory(_ id: String, _ change: CategoryChange) async -> Result<CopyCategory, RecordsFailure> {
        do {
            let changed = try await services.accounts.changeCategory(id, change)
            Task { [sync = services.copy.sync] in await sync.sync() }
            return .success(changed)
        } catch {
            return .failure(error)
        }
    }

    /// «План месяца» (roadmap №7): set on the server, then the copy brings it with the settings. `nil` — it went.
    func setMonthPlan(_ minor: Int?) async -> RecordsFailure? {
        do {
            try await services.accounts.setMonthPlan(minor)
            _ = await services.copy.sync.sync()
            return nil
        } catch {
            return error
        }
    }

    /// «Новый счёт» of «Настройки → Счета» (roadmap №6): added on the server, then the copy follows.
    func addAccount(_ account: NewAccount) async -> Result<RecordAccount, RecordsFailure> {
        do {
            let added = try await services.accounts.addAccount(account)
            Task { [sync = services.copy.sync] in await sync.sync() }
            return .success(added)
        } catch {
            return .failure(error)
        }
    }

    /// «Счета»: renamed, hidden or shown on the server, then the copy follows.
    func changeAccount(_ id: String, _ change: AccountChange) async -> Result<RecordAccount, RecordsFailure> {
        do {
            let changed = try await services.accounts.changeAccount(id, change)
            Task { [sync = services.copy.sync] in await sync.sync() }
            return .success(changed)
        } catch {
            return .failure(error)
        }
    }

    /// «Счета»: the copy's accounts with their balances as Home counts them, hidden ones too; empty before the copy.
    func copyAccountRows() async -> [AccountRow] {
        guard let summary = await Self.countedBalances(copy: services.copy, memory: services.balanceCheck) else { return [] }
        return summary.accounts.map {
            AccountRow(
                id: $0.account.id, name: $0.account.name, kind: $0.account.kind, currency: $0.account.currency,
                isHidden: $0.account.isHidden, sortOrder: $0.account.sortOrder, balanceMinor: $0.balanceMinor
            )
        }
    }

    /// The copy's categories, hidden ones too; empty before it loads.
    func copyCategories() async -> [CopyCategory] {
        (try? await services.copy.store.categories()) ?? []
    }

    /// Wallet cards → Kapelka accounts, in the order the cards first paid (FT-179).
    var cards: [CardAccount] {
        services.cards.cards
    }

    /// The server's accounts for «Карты → счета» (#415), hidden ones too; the saved cards follow them at once
    /// (`CardAccountsSource`).
    func cardAccounts() async -> Result<[RecordAccount], RecordsFailure> {
        await CardAccountsSource(cards: services.cards) { [client = services.accounts] () async throws(RecordsFailure) in
            try await client.accounts()
        }.read()
    }

    /// Every field is checked before any is written. A payment waiting on the phone goes with the new account; a card's
    /// currency counts from the next payment, since a payment's amount is read when it lands in the queue.
    func saveSettings(
        address: String,
        token: String,
        cards: [CardAccount],
        removedCards: Set<String>
    ) async throws(SettingsError) {
        do {
            try CardAccountStore.check(cards)
        } catch {
            switch error {
            case let .tooLong(card): throw .accountTooLong(card: card)
            }
        }
        try services.settings.save(address: address, token: token)
        // Checked above, so it does not throw here
        try? services.cards.save(cards, removing: removedCards)
        isConfigured = services.settings.isConfigured
        await services.queue.settingsChanged()
        // The token's notification goes, and a new refusal is news again (FT-253)
        await services.feedback.settingsChanged()
        Task { await services.queue.flush() }
    }

    /// «Проверить связь» with the fields as typed (#283): nothing is saved before «Сохранить».
    func checkConnection(address: String, token: String) async -> String {
        await services.health.run(address: address, typedToken: token, savedToken: services.settings.savedToken).text
    }
}

/// `beginBackgroundTask` for the request in flight. Out of time, iOS calls the handler, and the task must end right
/// there — an app that ends it later is killed.
@MainActor
private final class FinishingTime {
    private var task: UIBackgroundTaskIdentifier = .invalid

    func begin(onExpiration: @escaping @MainActor () -> Void) {
        task = UIApplication.shared.beginBackgroundTask(withName: "kapelka.finish-sending") { [self] in
            onExpiration()
            end()
        }
    }

    func end() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}

enum SettingsMessage {
    static let badAddress = "Нужен адрес вида https://пк.tailnet.ts.net (http — только localhost)"

    static func text(for error: SettingsError) -> String {
        switch error {
        case .badAddress: badAddress
        case .badToken: "Токен — латиница и цифры, без пробелов"
        case .noToken: "Вставьте токен"
        case let .keychain(status): "Не получилось сохранить токен на телефоне. Перезапустите Kapelka и попробуйте снова (код \(status))"
        case let .accountTooLong(card): "Счёт для «\(card)» длиннее \(CardAccountStore.accountLimit) символов"
        }
    }
}
