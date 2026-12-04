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
