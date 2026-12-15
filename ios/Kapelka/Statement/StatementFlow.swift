import Foundation
import Observation

/// The user's accounts with balances and categories, from the copy on the phone (#481): the choices of the screens.
struct StatementBook: Equatable, Sendable {
    var accounts: [AccountBalance] = []
    var categories: [CopyCategory] = []

    /// The accounts a statement can go to: visible and in сум, as the review and the commit take them.
    var usable: [AccountBalance] {
        accounts.filter { !$0.account.isHidden && $0.account.currency == "UZS" }
    }

    /// The accounts a transfer of the review can name: in сум, hidden too — the server moves money to a hidden deposit (#974).
    var movable: [AccountBalance] {
        accounts.filter { $0.account.currency == "UZS" }
    }

    func account(_ id: String?) -> CopyAccount? {
        accounts.first { $0.id == id }?.account
    }

    func name(of id: String?) -> String {
        account(id)?.name ?? "Счёт"
    }

    /// The visible categories of one type, in the user's order.
    func categories(of type: Record.Kind) -> [CopyCategory] {
        categories.filter { $0.type == type && !$0.isHidden }.sorted { $0.sortOrder < $1.sortOrder }
    }

    func category(_ id: String?) -> CopyCategory? {
        categories.first { $0.id == id }
    }
}

/// What the receipts of the flow need of the phone (#629): their text, and the Apple Pay payments of the queue the review
/// cannot see. The app wires the queue; the tests and the statements alone take none.
struct ReceiptQueue: Sendable {
    /// The payment of the queue a receipt's purchase is, on the account the review gave its card.
    var match: @Sendable (_ operation: StatementOperation, _ accountId: String?) async -> ReceiptPayment? = { _, _ in nil }
    /// Puts the receipt's amount into the payment Wallet gave without one, and sends the queue; `false` — it is not
    /// such a payment any more.
    var fill: @Sendable (_ clientId: UUID, _ amountMinor: Int) async -> Bool = { _, _ in false }
    var readFile: @Sendable (URL) async throws -> String = { url in try await ReceiptReader.text(of: url) }
    var readPicture: @Sendable (Data) async throws -> String = { data in try await ReceiptReader.text(ofImage: data) }
}

/// «Сверка по выписке» on the phone (#628): the files and the account of each card → `parse` and `review` → the answers →
/// `commit` → «Готово». Only with the server at hand: nothing waits in the queue. What is written comes to the copy on
/// the phone by the usual synchronisation (#480), started right after the commit.
///
/// A bank's receipt (#629) is a statement of one operation and takes the same steps: the phone reads its text
/// (`ReceiptReader`), `POST /api/statements/receipt` gives the operations, the same `review` and `commit` write them. A
/// receipt's card may be a stranger's (the recipient of a transfer): «Не моя» leaves its operations out. A purchase that
/// is an Apple Pay payment of the queue (`ReceiptPayment`) is not written again: a payment without an amount gets it,
/// a waiting one goes by itself.
@MainActor
@Observable
final class StatementFlow {
    enum Step: Equatable {
        case files
        case review
        case done
    }

    struct File: Identifiable, Equatable {
        enum State: Equatable {
            case reading
            case read(ParsedStatement)
            case failed(String)
        }

        let id: UUID
        let name: String
        var state: State
        /// A bank's receipt: its text as the phone read it, sent again by «Повторить» — no file is kept (#629).
        var receiptText: String? = nil

        var isReceipt: Bool { receiptText != nil }
    }

    /// A card the files name, with the number of its rows and the files it came from.
    struct Card: Identifiable, Equatable {
        let last4: String
        var count: Int
        /// `tbc`, `payme`, in the order met.
        var sources: [String]

        var id: String { last4 }
    }

    /// What «Готово» shows.
    struct Done: Equatable {
        let committed: StatementCommitted
        /// Operations the server had taken otherwise before (409): left out of this commit.
        let takenOtherwise: Int
        /// Apple Pay payments a receipt gave the amount to (#629): they go with the queue.
        var filled: [Capture] = []
        /// Receipt operations that are payments waiting in the queue: not written again.
        var waiting = 0
        /// Questions left without an answer, by account (#976): the bank's balance already holds them, Kapelka's not yet.
        var unanswered: [String: Int] = [:]
    }

    private(set) var step: Step = .files
    private(set) var files: [File] = []
    /// Card's last four digits → account id.
    private(set) var choices: [String: String] = [:]
    /// Cards of a receipt that are not the user's (#629): the recipient of a transfer. Their operations stay out.
    private(set) var notMine: Set<String> = []
    /// The Apple Pay payment of the queue each receipt operation is, by `externalId`, found after the review.
    private(set) var payments: [String: ReceiptPayment] = [:]
    /// «Это другая оплата»: the operation is written as the review says.
    private(set) var otherPayments: Set<String> = []
    /// Payments of the queue already given a receipt's amount by «Записать», by `externalId`: not filled twice when
    /// «Записать» is pressed again.
    private(set) var filledPayments: [String: Capture] = [:]
    private(set) var book = StatementBook()
    /// The copy on the phone had no accounts (the first run): it is being brought up to the server (#639).
    private(set) var isLoadingBook = false
    private(set) var review: StatementReview?
    private(set) var decisions = StatementDecisions()
    private(set) var isBusy = false
    /// Why the last step did not go through; shown over the main button.
    private(set) var problem: String?
    private(set) var done: Done?

    /// «Сверить» of «Готово» (#640): the balances checked in the app and the adjustments written; `nil` — the tests that
    /// take none.
    let balanceChecks: BalanceChecks?

    private let client: StatementClient
    private let memory: StatementCardMemory
    private let loadBook: @Sendable () async -> StatementBook
    private let synced: @Sendable () async -> Void
    private let receipts: ReceiptQueue
    private let inbox: SharedInbox
    /// Receipts that wait for a connection (#647); `nil` — none kept (the tests that do not look).
    private let waiting: WaitingReceipts?

    init(
        client: StatementClient,
        memory: StatementCardMemory,
        loadBook: @escaping @Sendable () async -> StatementBook,
        synced: @escaping @Sendable () async -> Void,
        receipts: ReceiptQueue = ReceiptQueue(),
        inbox: SharedInbox = .app,
        waiting: WaitingReceipts? = nil,
        balance: BalanceAdjuster? = nil
    ) {
        balanceChecks = balance.map(BalanceChecks.init)
        self.client = client
        self.memory = memory
        self.loadBook = loadBook
        self.synced = synced
        self.receipts = receipts
        self.inbox = inbox
        self.waiting = waiting
    }

    // MARK: - Files and cards

    func load() async {
        restoreWaiting()
        book = await loadBook()
        if book.accounts.isEmpty {
            // The first run: the copy on the phone has not come yet — bring it up once and read it again (#639)
            isLoadingBook = true
            await synced()
            book = await loadBook()
            isLoadingBook = false
        }
        rememberedChoices()
        await sendWaiting()
    }

    /// The receipts that waited for a connection come back as rows that did not go (#647), before anything else.
    private func restoreWaiting() {
        guard let waiting else { return }
        let shown = Set(files.map(\.id))
        let restored = waiting.all().filter { !shown.contains($0.id) }.map { receipt in
            File(
                id: receipt.id,
                name: receipt.name,
                state: .failed(StatementFailure.later(.offline).receiptMessage),
                receiptText: receipt.text
            )
        }
        files.insert(contentsOf: restored, at: 0)
    }

    /// Each waiting receipt is tried once as the screen opens: the connection may be back.
    private func sendWaiting() async {
        guard let waiting else { return }
        let ids = Set(waiting.all().map(\.id))
        for file in files where ids.contains(file.id) && canRetry(file) {
            await retry(file.id)
        }
    }

    /// Why a card cannot be given an account (#639): the accounts are still loading, the copy has none, or none is
    /// visible and in сум. `nil` — there are accounts to choose from.
    var accountsNote: String? {
        guard book.usable.isEmpty else { return nil }
        if isLoadingBook { return "Загружаю счета с сервера…" }
        if book.accounts.isEmpty {
            return "Счета ещё не загружены на телефон — нужна связь с сервером. Закройте сверку и откройте снова, когда связь будет"
        }
        return "Нет видимого счёта в сумах — добавьте его в Mini App"
    }

    /// Every operation of the files read, in their order.
    var operations: [StatementOperation] {
        files.flatMap { file -> [StatementOperation] in
            guard case let .read(parsed) = file.state else { return [] }
            return parsed.operations
        }
    }

    var cards: [Card] {
        var cards: [Card] = []
        for operation in operations {
            guard let last4 = operation.cardLast4 else { continue }
            if let index = cards.firstIndex(where: { $0.last4 == last4 }) {
                cards[index].count += 1
                if !cards[index].sources.contains(operation.source) {
                    cards[index].sources.append(operation.source)
                }
            } else {
                cards.append(Card(last4: last4, count: 1, sources: [operation.source]))
            }
        }
        return cards
    }

    /// The operations that go to the review: those of a card «Не моя» stay out.
    var reviewOperations: [StatementOperation] {
        operations.filter { operation in operation.cardLast4.map { !notMine.contains($0) } ?? true }
    }

    /// The first card still without an account: «Выберите счёт для карты ····7710».
    var cardWithoutAccount: String? {
        cards.first { choices[$0.last4] == nil && !notMine.contains($0.last4) }?.last4
    }

    var isReading: Bool {
        files.contains { $0.state == .reading }
    }

    /// Every file is a bank's receipt (#629): the screens say «Чек», not «Выписка».
    var isReceiptOnly: Bool {
        !files.isEmpty && files.allSatisfy(\.isReceipt)
    }

    var canReview: Bool {
        !reviewOperations.isEmpty && !isReading && cardWithoutAccount == nil && !isBusy
    }

    /// A shared file can join this flow: after «Готово» there is no screen of files, so it starts a new one.
    var takesFiles: Bool {
        step != .done
    }

    /// Reads each file and sends it to `parse` — a receipt (PDF, picture) to `receipt` — one after another; a file not
    /// read stays in the list with its reason. A copy «Открыть в Kapelka» put into the app's Inbox goes once read or
    /// not: its names and cards are not kept (#629).
    func add(_ urls: [URL]) async {
        for url in urls {
            defer { inbox.remove([url]) }
            if ReceiptReader.isReceipt(url) {
                await addReceipt(name: url.lastPathComponent) { [receipts] in
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    return try await receipts.readFile(url)
                }
                continue
            }
            let file = File(id: UUID(), name: url.lastPathComponent, state: .reading)
            files.append(file)
            let state: File.State
            do {
                state = .read(try await client.parse(try Self.contents(of: url)))
            } catch let failure as StatementFailure {
                state = .failed(failure.message)
            } catch {
                state = .failed("Не открыл файл на телефоне")
            }
            guard let index = files.firstIndex(where: { $0.id == file.id }) else { continue }
            files[index].state = state
        }
        rememberedChoices()
        problem = nil
    }

    /// A receipt's picture from «Фото» (#629); `nil` — «Фото» did not give it, and the row says so.
    func addPicture(_ data: Data?, name: String) async {
        if let data {
            await addReceipt(name: name) { [receipts] in try await receipts.readPicture(data) }
        } else {
            files.append(File(id: UUID(), name: name, state: .failed(Self.photoNotLoaded), receiptText: ""))
        }
        rememberedChoices()
        problem = nil
    }

    static let photoNotLoaded = "Не открыл фото — выберите его ещё раз"
    static let paymentChanged = "Оплата Apple Pay изменилась, пока шла сверка: операция чека снова в списке — проверьте её"


    /// The receipt's text read on the phone, then `POST /api/statements/receipt`. The text is kept for «Повторить»: without
    /// a connection the receipt stays on the screen, nothing is lost.
    private func addReceipt(name: String, read: @Sendable () async throws -> String) async {
        let file = File(id: UUID(), name: name, state: .reading, receiptText: "")
        files.append(file)
        let text: String
        do {
            text = try await read()
        } catch {
            let message = (error as? ReceiptReadFailure)?.message ?? ReceiptReadFailure.unreadable.message
            update(file.id) { $0.state = .failed(message) }
            return
        }
        update(file.id) { $0.receiptText = text }
        await sendReceipt(file.id, text: text, name: name)
    }

    private func sendReceipt(_ id: UUID, text: String, name: String) async {
        let state: File.State
        do {
            state = .read(try await client.receipt(text: text, fileName: name))
            waiting?.remove(id)
        } catch {
            state = .failed(error.receiptMessage)
            // No answer to go by: the text waits on the phone for the next opening (#647); a refusal does not
            if case .later = error {
                waiting?.keep(id: id, name: name, text: text)
            } else {
                waiting?.remove(id)
            }
        }
        update(id) { $0.state = state }
    }

    /// The receipt's text sent again: a receipt that did not go for want of a connection.
    func retry(_ id: UUID) async {
        guard let file = files.first(where: { $0.id == id }), let text = file.receiptText, !text.isEmpty,
              case .failed = file.state
        else { return }
        update(id) { $0.state = .reading }
        await sendReceipt(id, text: text, name: file.name)
        rememberedChoices()
    }

    /// The file can go again: a receipt whose text was read and did not reach the server.
    func canRetry(_ file: File) -> Bool {
        guard case .failed = file.state, let text = file.receiptText else { return false }
        return !text.isEmpty
    }

    private func update(_ id: UUID, _ change: (inout File) -> Void) {
        guard let index = files.firstIndex(where: { $0.id == id }) else { return }
        change(&files[index])
    }

    func remove(_ id: UUID) {
        files.removeAll { $0.id == id }
        waiting?.remove(id)
        problem = nil
    }

    /// The account of a card, remembered for the next statement.
    func choose(_ accountId: String, for card: String) {
        choices[card] = accountId
        notMine.remove(card)
        memory.remember([card: accountId])
        problem = nil
    }

    /// «Не моя»: a receipt's card of someone else — a transfer's recipient (#629). Not remembered: the next receipt asks again.
    func markNotMine(_ card: String) {
        choices[card] = nil
        notMine.insert(card)
        problem = nil
    }

    /// A card a receipt names: it can be «Не моя»; a statement's card is always the user's.
    func isReceiptCard(_ card: String) -> Bool {
        files.contains { file in
            guard file.isReceipt, case let .read(parsed) = file.state else { return false }
            return parsed.operations.contains { $0.cardLast4 == card }
        }
    }

    private func rememberedChoices() {
        let missing = cards.map(\.last4).filter { choices[$0] == nil }
        let remembered = memory.choices(for: missing, usable: Set(book.usable.map(\.id)))
        choices.merge(remembered) { current, _ in current }
    }

    private static func contents(of url: URL) throws -> Data {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        return try Data(contentsOf: url)
    }

    // MARK: - Review

    func startReview() async {
        guard canReview else { return }
        isBusy = true
        problem = nil
        defer { isBusy = false }
        let present = Set(cards.map(\.last4)).subtracting(notMine)
        do {
            let review = try await client.review(operations: reviewOperations, cards: choices.filter { present.contains($0.key) })
            // Back to the files and «Проверить» again keeps the answers that still hold (#639)
            decisions = self.review.map { decisions.carried(from: $0, to: review) } ?? StatementDecisions()
            self.review = review
            payments = await paymentsOf(review)
            otherPayments = otherPayments.intersection(payments.keys)
            filledPayments = [:]
            step = .review
            memory.reviewed(at: Date())
        } catch {
            problem = error.message
            if error == .accountGone || error == .accountUnusable {
                await accountsChanged(error)
            }
        }
    }

    /// An account of the statement cannot take it any more — deleted, hidden or not in сум since the copy was read
    /// (#639). The copy comes up to the server and is read again; a card whose account went waits for another on the
    /// screen of files, an answer naming one is taken back, and the line over the button says which to choose.
    private func accountsChanged(_ failure: StatementFailure) async {
        await synced()
        book = await loadBook()
        let usable = Set(book.usable.map(\.id))
        let lostCards = choices.filter { !usable.contains($0.value) }.map(\.key).sorted()
        for card in lostCards { choices[card] = nil }
        let lostAnswers = decisions.answers.filter { $0.value.accountIds.contains { !usable.contains($0) } }.map(\.key)
        for id in lostAnswers { decisions.answers[id] = nil }
        let movable = Set(book.movable.map(\.id))
        let lostTransfer = review?.transfer.contains { !movable.contains($0.fromAccountId) || !movable.contains($0.toAccountId) } ?? false
        if step == .review, !lostCards.isEmpty || lostTransfer {
            step = .files
        }
        if let card = lostCards.first {
            problem = "Счёт карты ····\(card) скрыт, удалён или не в сумах — выберите другой"
        } else if !lostAnswers.isEmpty {
            problem = lostAnswers.count == 1
                ? "Счёт в одном ответе скрыт, удалён или не в сумах — ответьте на вопрос ещё раз"
                : "Счета в \(lostAnswers.count) ответах скрыты, удалены или не в сумах — ответьте на вопросы ещё раз"
        } else if lostTransfer {
            problem = "Счёт перевода между счетами удалён или не в сумах — нажмите «Проверить» ещё раз"
        } else {
            problem = failure.message
        }
    }

    /// From the review back to the files: a change there reviews again.
    func back() {
        guard step == .review, !isBusy else { return }
        step = .files
        problem = nil
    }

    /// Another category for a row of «Новые»: it is written again if it was left out.
    func setCategory(_ categoryId: String, for externalId: String) {
        decisions.categories[externalId] = categoryId
        decisions.answers[externalId] = nil
    }

    func answer(_ answer: StatementAnswer, for externalId: String) {
        decisions.answers[externalId] = answer
    }

    /// The row's comment (#712): written as the record's note; an empty one is none.
    func setNote(_ text: String, for externalId: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        decisions.notes[externalId] = trimmed.isEmpty ? nil : trimmed
    }

    /// A category «Новая категория» added in the sheet (#711): chosen at once, before the copy has it.
    func remember(_ category: CopyCategory) {
        guard book.category(category.id) == nil else { return }
        book.categories.append(category)
    }

    /// «Снять ответ» (#643): a question waits for an answer again, a new row has its guessed category back.
    func clear(_ externalId: String) {
        decisions.answers[externalId] = nil
        decisions.categories[externalId] = nil
    }

    var body: StatementCommitBody {
        guard let review else { return StatementCommitBody() }
        return covered.reduce(StatementCommitPlan.body(review, decisions)) { body, externalId in body.removing(externalId) }
    }

    /// Questions without an answer: not written this time.
    var unanswered: Int {
        (review?.ask ?? []).filter {
            decisions.answers[$0.operation.externalId] == nil && !covered.contains($0.operation.externalId)
        }.count
    }

    /// The questions without an answer by the account of their card (#976): «Совпадает с банком?» warns of them.
    var unansweredByAccount: [String: Int] {
        var counts: [String: Int] = [:]
        for item in review?.ask ?? [] where decisions.answers[item.operation.externalId] == nil
            && !covered.contains(item.operation.externalId) {
            guard let accountId = item.accountId else { continue }
            counts[accountId, default: 0] += 1
        }
        return counts
    }

    // MARK: - Apple Pay payments of a receipt (#629)

    /// The payments the user did not call «другая».
    var activePayments: [(externalId: String, payment: ReceiptPayment)] {
        payments.filter { !otherPayments.contains($0.key) }.sorted { $0.key < $1.key }.map { ($0.key, $0.value) }
    }

    /// Operations a payment of the queue stands for: not written by the commit.
    var covered: Set<String> {
        Set(activePayments.map(\.externalId))
    }

    /// What «Записать» does: items of the commit and payments still to be given their amount.
    var actionCount: Int {
        body.count + activePayments.filter { item in
            guard case .zeroAmount = item.payment else { return false }
            return filledPayments[item.externalId] == nil
        }.count
    }

    /// «Это другая оплата»: the operation is written as the review says.
    func notThisPayment(_ externalId: String) {
        otherPayments.insert(externalId)
    }

    /// The operation of a receipt by its id: for the rows of the payments.
    func operation(_ externalId: String) -> StatementOperation? {
        operations.first { $0.externalId == externalId }
    }

    /// The receipt's new and asked purchases that are payments of the queue. One payment answers one operation.
    private func paymentsOf(_ review: StatementReview) async -> [String: ReceiptPayment] {
        let candidates = review.new.map { ($0.operation, Optional($0.accountId)) } + review.ask.map { ($0.operation, $0.accountId) }
        var found: [String: ReceiptPayment] = [:]
        for (operation, accountId) in candidates where operation.source == "receipt" {
            guard let payment = await receipts.match(operation, accountId),
                  !found.values.contains(where: { $0.capture.clientId == payment.capture.clientId })
            else { continue }
            found[operation.externalId] = payment
        }
        return found
    }

    // MARK: - Commit

    /// Writes what was accepted, in parts of at most 2000. An operation the server says was taken otherwise before (409)
    /// leaves the part, and the part goes again: it is already counted as it was taken then.
    func commit() async {
        guard actionCount > 0, !isBusy else { return }
        isBusy = true
        problem = nil
        defer { isBusy = false }
        guard await filledPaymentsOrChanged() else { return }
        let filled = activePayments.compactMap { filledPayments[$0.externalId] }
        let waiting = activePayments.filter { if case .waiting = $0.payment { true } else { false } }.count
        var committed = StatementCommitted()
        var takenOtherwise = 0
        for var part in StatementCommitPlan.chunks(body) {
            while !part.isEmpty {
                do {
                    committed = committed.adding(try await client.commit(part))
                    break
                } catch let .conflict(_, externalId) {
                    let rest = part.removing(externalId)
                    // The server named an operation the part does not hold: sending it again would loop
                    guard rest.count < part.count else {
                        problem = StatementFailure.refused.message
                        return
                    }
                    takenOtherwise += 1
                    part = rest
                } catch {
                    problem = error.message
                    if error == .accountGone || error == .accountUnusable {
                        await accountsChanged(error)
                    }
                    return
                }
            }
        }
        done = Done(
            committed: committed, takenOtherwise: takenOtherwise, filled: filled, waiting: waiting,
            unanswered: unansweredByAccount
        )
        step = .done
        let synced = synced
        Task { await synced() }
    }

    /// «Закрыть» with nothing to write (#919): the pairs of «Уже есть» still go, once and quietly — a failure only means a
    /// later statement may ask about them again. Not awaited: the screen closes at once.
    func sendMatchedOnClose() {
        guard actionCount == 0, !isBusy else { return }
        let matched = self.body.matchedOnly
        guard !matched.isEmpty else { return }
        let client = client
        Task {
            for part in StatementCommitPlan.chunks(matched) {
                _ = try? await client.commit(part)
            }
        }
    }

    /// Gives each payment without an amount the receipt's, once. A payment that is not such any more — sent or deleted
    /// while the review was open — leaves the payments: its operation is back in the list as the review says, and the
    /// commit waits for the user to look at it (`false`), rather than losing it silently.
    private func filledPaymentsOrChanged() async -> Bool {
        var changed: [String] = []
        for (externalId, payment) in activePayments where filledPayments[externalId] == nil {
            guard case let .zeroAmount(capture) = payment, let operation = operation(externalId) else { continue }
            if await receipts.fill(capture.clientId, operation.amountMinor) {
                filledPayments[externalId] = capture
            } else {
                changed.append(externalId)
            }
        }
        guard changed.isEmpty else {
            otherPayments.formUnion(changed)
            problem = Self.paymentChanged
            return false
        }
        return true
    }
}
