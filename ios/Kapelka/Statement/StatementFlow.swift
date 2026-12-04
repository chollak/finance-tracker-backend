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

/// «Сверка по выписке» on the phone (#628): the files and the account of each card → `parse` and `review` → the answers →
/// `commit` → «Готово». Only with the server at hand: nothing waits in the queue. What is written comes to the copy on
/// the phone by the usual synchronisation (#480), started right after the commit.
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
    }

    private(set) var step: Step = .files
    private(set) var files: [File] = []
    /// Card's last four digits → account id.
    private(set) var choices: [String: String] = [:]
    private(set) var book = StatementBook()
    private(set) var review: StatementReview?
    private(set) var decisions = StatementDecisions()
    private(set) var isBusy = false
    /// Why the last step did not go through; shown over the main button.
    private(set) var problem: String?
    private(set) var done: Done?

    private let client: StatementClient
    private let memory: StatementCardMemory
    private let loadBook: @Sendable () async -> StatementBook
    private let synced: @Sendable () async -> Void

    init(
        client: StatementClient,
        memory: StatementCardMemory,
        loadBook: @escaping @Sendable () async -> StatementBook,
        synced: @escaping @Sendable () async -> Void
    ) {
        self.client = client
        self.memory = memory
        self.loadBook = loadBook
        self.synced = synced
    }

    // MARK: - Files and cards

    func load() async {
        book = await loadBook()
        rememberedChoices()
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

    /// The first card still without an account: «Выберите счёт для карты ····7710».
    var cardWithoutAccount: String? {
        cards.first { choices[$0.last4] == nil }?.last4
    }

    var isReading: Bool {
        files.contains { $0.state == .reading }
    }

    var canReview: Bool {
        !operations.isEmpty && !isReading && cardWithoutAccount == nil && !isBusy
    }

    /// Reads each file and sends it to `parse`, one after another; a file not read stays in the list with its reason.
    func add(_ urls: [URL]) async {
        for url in urls {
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

    func remove(_ id: UUID) {
        files.removeAll { $0.id == id }
        problem = nil
    }

    /// The account of a card, remembered for the next statement.
    func choose(_ accountId: String, for card: String) {
        choices[card] = accountId
        memory.remember([card: accountId])
        problem = nil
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
        let present = Set(cards.map(\.last4))
        do {
            review = try await client.review(operations: operations, cards: choices.filter { present.contains($0.key) })
            decisions = StatementDecisions()
            step = .review
        } catch {
            problem = error.message
            if error == .accountGone {
                await load()
            }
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

    /// «Снять ответ» (#643): a question waits for an answer again, a new row has its guessed category back.
    func clear(_ externalId: String) {
        decisions.answers[externalId] = nil
        decisions.categories[externalId] = nil
    }

    var body: StatementCommitBody {
        review.map { StatementCommitPlan.body($0, decisions) } ?? StatementCommitBody()
    }

    /// Questions without an answer: not written this time.
    var unanswered: Int {
        (review?.ask ?? []).filter { decisions.answers[$0.operation.externalId] == nil }.count
    }

    // MARK: - Commit

    /// Writes what was accepted, in parts of at most 2000. An operation the server says was taken otherwise before (409)
    /// leaves the part, and the part goes again: it is already counted as it was taken then.
    func commit() async {
        let body = body
        guard !body.isEmpty, !isBusy else { return }
        isBusy = true
        problem = nil
        defer { isBusy = false }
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
                    return
                }
            }
        }
        done = Done(committed: committed, takenOtherwise: takenOtherwise)
        step = .done
        let synced = synced
        Task { await synced() }
    }
}
