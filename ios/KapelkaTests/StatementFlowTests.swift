import Foundation
import Testing
@testable import Kapelka

/// «Сверка по выписке» end to end against a scripted server (#628): files → cards → review → answers → commit → sync.
@MainActor
@Suite("Выписка: шаги на телефоне")
struct StatementFlowTests {
    private final class Synced: @unchecked Sendable {
        private let lock = NSLock()
        private var count = 0
        var value: Int { lock.withLock { count } }
        func add() { lock.withLock { count += 1 } }
    }

    nonisolated private static func account(_ id: String, _ name: String, currency: String = "UZS", hidden: Bool = false) -> AccountBalance {
        AccountBalance(
            account: CopyAccount(id: id, name: name, kind: "card", currency: currency, openingBalanceMinor: 0,
                                 openingDate: "2026-10-01", openingAt: nil, isHidden: hidden, sortOrder: 0, seq: 1),
            balanceMinor: 100
        )
    }

    nonisolated private static let book = StatementBook(
        accounts: [account("card", "Карта TBC"), account("uzcard", "Uzcard"), account("usd", "Доллары", currency: "USD"),
                   account("old", "Старая", hidden: true)],
        categories: []
    )

    private func flow(_ replies: [FakeTransport.Reply], memory: StatementCardMemory) -> (StatementFlow, FakeTransport, Synced) {
        let transport = FakeTransport(replies)
        let settings = TestSettings()
        let synced = Synced()
        let flow = StatementFlow(
            client: StatementClient(configuration: { settings.recordsAccess }, transport: transport),
            memory: memory,
            loadBook: { Self.book },
            synced: { synced.add() }
        )
        return (flow, transport, synced)
    }

    /// The accounts the copy gives; a test changes them as the server would between two reads.
    private final class Books: @unchecked Sendable {
        private let lock = NSLock()
        private var books: [StatementBook]
        private var reads = 0
        init(_ books: [StatementBook]) { self.books = books }
        /// The next book; the last one stays.
        func next() -> StatementBook {
            lock.withLock {
                defer { reads += 1 }
                return books[min(reads, books.count - 1)]
            }
        }
    }

    private func flow(_ replies: [FakeTransport.Reply], memory: StatementCardMemory, books: Books) -> (StatementFlow, Synced) {
        let settings = TestSettings()
        let synced = Synced()
        let flow = StatementFlow(
            client: StatementClient(configuration: { settings.recordsAccess }, transport: FakeTransport(replies)),
            memory: memory,
            loadBook: { books.next() },
            synced: { synced.add() }
        )
        return (flow, synced)
    }

    private func file(_ name: String) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appending(path: "628-\(UUID().uuidString)-\(name)")
        try Data("PK".utf8).write(to: url)
        return url
    }

    private func memory() throws -> (StatementCardMemory, () -> Void) {
        let suite = "statement-flow-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        return (StatementCardMemory(defaults: defaults), { defaults.removePersistentDomain(forName: suite) })
    }

    @Test("файлы → карты: запомненный счёт подставлен, новый ждёт выбора; нечитаемый файл остаётся с причиной")
    func files() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        memory.remember(["4821": "card", "7710": "old"])
        let unreadable = #"{"success":false,"error":{"code":"STATEMENT_UNREADABLE","message":"x","context":{"reason":"unknown_format"}}}"#
        let (flow, _, _) = flow([
            .http(200, body: StatementBodies.parsed([StatementBodies.operation("tbc:1"), StatementBodies.operation("tbc:2")])),
            .http(200, body: StatementBodies.parsed(source: "payme", [
                StatementBodies.operation("payme:a:1", source: "payme"), StatementBodies.operation("payme:b:1", card: "7710", source: "payme"),
            ])),
            .http(400, body: unreadable),
        ], memory: memory)
        await flow.load()
        await flow.add([try file("Statement.xlsx"), try file("payme.xlsx"), try file("photo.xlsx")])

        #expect(flow.cards == [StatementFlow.Card(last4: "4821", count: 3, sources: ["tbc", "payme"]),
                               StatementFlow.Card(last4: "7710", count: 1, sources: ["payme"])])
        // The hidden account remembered for 7710 is not offered
        #expect(flow.choices == ["4821": "card"])
        #expect(flow.cardWithoutAccount == "7710")
        #expect(!flow.canReview)
        #expect(flow.files[2].state == .failed(StatementFailure.unreadable(reason: "unknown_format").message))
        #expect(StatementFilesScreen.caption(of: flow.files[1]) == "Payme · 2 карты · 2 строки")
        #expect(StatementFilesScreen.caption(of: flow.files[0]) == "Выписка TBC · 21 ноя · 2 строки")

        flow.choose("uzcard", for: "7710")
        #expect(flow.canReview)
        #expect(memory.account(for: "7710") == "uzcard")
        #expect(flow.book.usable.map(\.id) == ["card", "uzcard"])
    }

    @Test("проверка → ответы → запись: 409 убирает свою позицию, остальное пишется; затем синхронизация")
    func reviewAndCommit() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        memory.remember(["4821": "card"])
        let review = StatementBodies.review(
            new: [StatementBodies.newItem(StatementBodies.operation("tbc:1"), category: StatementBodies.category("food", "Продукты"))],
            ask: [StatementBodies.askItem(StatementBodies.operation("tbc:2", kind: "card_transfer"), reason: "card_transfer"),
                  StatementBodies.askItem(StatementBodies.operation("tbc:3", kind: "card_transfer"), reason: "card_transfer")],
            summary: #"{"operations":3,"from":"2026-11-21","to":"2026-11-21"}"#
        )
        let (flow, transport, synced) = flow([
            .http(200, body: StatementBodies.parsed([StatementBodies.operation("tbc:1"), StatementBodies.operation("tbc:2"),
                                                     StatementBodies.operation("tbc:3")])),
            .http(200, body: review),
            .http(409, body: StatementBodies.conflict("tbc:2")),
            .http(200, body: StatementBodies.committed()),
        ], memory: memory)
        await flow.load()
        await flow.add([try file("Statement.xlsx")])
        await flow.startReview()
        #expect(flow.step == .review)
        #expect(flow.unanswered == 2)
        #expect(flow.body.count == 1)

        // «Не записывать» answers the question and leaves the row out; «Снять ответ» brings the question back (#643)
        flow.answer(.skip, for: "tbc:3")
        #expect(flow.unanswered == 1)
        flow.answer(.skip, for: "tbc:1")
        flow.setCategory("cafe", for: "tbc:1")
        #expect(flow.decisions.answers["tbc:1"] == nil)
        flow.answer(.skip, for: "tbc:1")
        #expect(flow.body.count == 0)
        flow.clear("tbc:1")
        flow.clear("tbc:3")
        #expect(flow.decisions == StatementDecisions())
        #expect(flow.unanswered == 2)

        flow.answer(.move(otherAccountId: "uzcard"), for: "tbc:2")
        #expect(flow.unanswered == 1)
        #expect(flow.body.count == 2)
        await flow.commit()

        #expect(flow.step == .done)
        #expect(flow.done?.takenOtherwise == 1)
        #expect(flow.done?.committed.expense.count == 1)
        // The question left without an answer, by its card's account: «Совпадает с банком?» warns of it (#976)
        #expect(flow.done?.unanswered == ["card": 1])
        let requests = await transport.requests
        #expect(requests.map { $0.url?.path() } == ["/api/statements/parse", "/api/statements/review",
                                                    "/api/statements/commit", "/api/statements/commit"])
        let reviewBody = try #require(try JSONSerialization.jsonObject(with: (requests[1].httpBody ?? Data())) as? [String: Any])
        #expect(reviewBody["cards"] as? [[String: String]] == [["cardLast4": "4821", "accountId": "card"]])
        let first = try #require(try JSONSerialization.jsonObject(with: (requests[2].httpBody ?? Data())) as? [String: Any])
        let last = try #require(try JSONSerialization.jsonObject(with: (requests[3].httpBody ?? Data())) as? [String: Any])
        #expect((first["moves"] as? [Any])?.count == 1)
        #expect((last["moves"] as? [Any])?.count == 0)
        #expect((last["records"] as? [Any])?.count == 1)
        for _ in 0..<100 where synced.value == 0 {
            await Task.yield()
        }
        #expect(synced.value == 1)
    }

    private static let askReview = StatementBodies.review(
        new: [StatementBodies.newItem(StatementBodies.operation("tbc:1"), category: StatementBodies.category("food", "Продукты"))],
        ask: [StatementBodies.askItem(StatementBodies.operation("tbc:2", kind: "card_transfer"), reason: "card_transfer"),
              StatementBodies.askItem(StatementBodies.operation("tbc:3", kind: "card_transfer"), reason: "card_transfer")],
        summary: #"{"operations":3,"from":"2026-11-21","to":"2026-11-21"}"#
    )

    private static let threeOperations = StatementBodies.parsed([
        StatementBodies.operation("tbc:1"), StatementBodies.operation("tbc:2"), StatementBodies.operation("tbc:3"),
    ])

    @Test("назад к файлам и снова «Проверить»: ответы на месте; строка, ушедшая в другую группу, спрашивается заново (#639)")
    func backKeepsAnswers() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        memory.remember(["4821": "card"])
        // The second review: tbc:3 is now new — its answer goes; tbc:2 is asked as before
        let changed = StatementBodies.review(
            new: [StatementBodies.newItem(StatementBodies.operation("tbc:1"), category: StatementBodies.category("food", "Продукты")),
                  StatementBodies.newItem(StatementBodies.operation("tbc:3"), category: StatementBodies.category("food", "Продукты"))],
            ask: [StatementBodies.askItem(StatementBodies.operation("tbc:2", kind: "card_transfer"), reason: "card_transfer")]
        )
        let (flow, _, _) = flow([
            .http(200, body: Self.threeOperations), .http(200, body: Self.askReview), .http(200, body: Self.askReview),
            .http(200, body: changed),
        ], memory: memory)
        await flow.load()
        await flow.add([try file("Statement.xlsx")])
        await flow.startReview()
        flow.setCategory("cafe", for: "tbc:1")
        flow.answer(.move(otherAccountId: "uzcard"), for: "tbc:2")
        flow.answer(.skip, for: "tbc:3")
        let answered = flow.decisions

        flow.back()
        #expect(flow.step == .files)
        await flow.startReview()
        #expect(flow.step == .review)
        #expect(flow.decisions == answered)
        #expect(flow.unanswered == 0)

        flow.back()
        await flow.startReview()
        #expect(flow.decisions.categories == ["tbc:1": "cafe"])
        #expect(flow.decisions.answers == ["tbc:2": .move(otherAccountId: "uzcard")])
    }

    @Test("запись: счёт в ответе скрыли — ответ снят, текст просит ответить ещё раз, а не «Сервер не принял» (#639)")
    func commitAnswerAccountHidden() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        memory.remember(["4821": "card"])
        let hidden = StatementBook(accounts: [Self.account("card", "Карта TBC"), Self.account("uzcard", "Uzcard", hidden: true)])
        let books = Books([Self.book, hidden])
        let refused = #"{"success":false,"error":{"code":"VALIDATION_ERROR","message":"x","context":{"field":"moves[0].toAccountId"}}}"#
        let (flow, synced) = flow([
            .http(200, body: Self.threeOperations), .http(200, body: Self.askReview), .http(400, body: refused),
        ], memory: memory, books: books)
        await flow.load()
        await flow.add([try file("Statement.xlsx")])
        await flow.startReview()
        flow.answer(.move(otherAccountId: "uzcard"), for: "tbc:2")
        flow.answer(.skip, for: "tbc:3")
        await flow.commit()

        #expect(flow.step == .review)
        #expect(synced.value == 1)
        #expect(flow.book.usable.map(\.id) == ["card"])
        #expect(flow.decisions.answers == ["tbc:3": .skip])
        #expect(flow.problem?.contains("ответьте на вопрос ещё раз") == true)
        #expect(flow.problem != StatementFailure.refused.message)
    }

    @Test("запись: счёт карты стал долларовым — назад к файлам, карта ждёт другой счёт (#639)")
    func commitCardAccountUnusable() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        memory.remember(["4821": "card"])
        let dollars = StatementBook(accounts: [Self.account("card", "Карта TBC", currency: "USD"), Self.account("uzcard", "Uzcard")])
        let books = Books([Self.book, dollars])
        let refused = #"{"success":false,"error":{"code":"VALIDATION_ERROR","message":"x","context":{"field":"currency"}}}"#
        let (flow, _) = flow([
            .http(200, body: Self.threeOperations), .http(200, body: Self.askReview), .http(400, body: refused),
        ], memory: memory, books: books)
        await flow.load()
        await flow.add([try file("Statement.xlsx")])
        await flow.startReview()
        await flow.commit()

        #expect(flow.step == .files)
        #expect(flow.cardWithoutAccount == "4821")
        #expect(flow.problem == "Счёт карты ····4821 скрыт, удалён или не в сумах — выберите другой")
        flow.choose("uzcard", for: "4821")
        #expect(flow.canReview)
    }

    @Test("первый запуск: копии ещё нет — счета подтягиваются синхронизацией; без связи экран объясняет, почему пусто (#639)")
    func firstRunAccounts() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        let loaded = Books([StatementBook(), Self.book])
        let (first, synced) = flow([], memory: memory, books: loaded)
        await first.load()
        #expect(synced.value == 1)
        #expect(first.book == Self.book)
        #expect(first.accountsNote == nil)

        let never = Books([StatementBook()])
        let (empty, _) = flow([], memory: memory, books: never)
        await empty.load()
        #expect(empty.book.usable.isEmpty)
        #expect(empty.accountsNote?.contains("ещё не загружены") == true)

        let onlyHidden = Books([StatementBook(accounts: [Self.account("old", "Старая", hidden: true)])])
        let (hiddenOnly, hiddenSynced) = flow([], memory: memory, books: onlyHidden)
        await hiddenOnly.load()
        #expect(hiddenSynced.value == 0)
        #expect(hiddenOnly.accountsNote == "Нет видимого счёта в сумах — добавьте его в Mini App")
    }

    @Test("без связи: понятный текст, шаг не меняется, ничего не записано")
    func offline() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        memory.remember(["4821": "card"])
        let (flow, _, synced) = flow([
            .http(200, body: StatementBodies.parsed([StatementBodies.operation("tbc:1")])),
            .failure(.notConnectedToInternet),
        ], memory: memory)
        await flow.load()
        await flow.add([try file("Statement.xlsx")])
        await flow.startReview()
        #expect(flow.step == .files)
        #expect(flow.problem == StatementFailure.later(.offline).message)
        #expect(flow.problem?.contains("только при связи") == true)
        #expect(synced.value == 0)
    }
}
