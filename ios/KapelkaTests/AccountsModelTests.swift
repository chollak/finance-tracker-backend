import Foundation
import Testing
@testable import Kapelka

/// «Настройки → Счета» (roadmap №6): the list, the last visible account, changes kept until the copy has them, and the
/// requests to the server.
@MainActor
@Suite("Счета в настройках")
struct AccountsModelTests {
    private static func row(_ id: String, _ name: String, hidden: Bool = false, order: Int, balance: Int? = 0) -> AccountRow {
        AccountRow(id: id, name: name, kind: "card", currency: "UZS", isHidden: hidden, sortOrder: order, balanceMinor: balance)
    }

    @Test("скрытые — в конце; последний видимый не скрыть; переименование держится, пока копия не догнала")
    func list() async throws {
        var stored = [Self.row("old", "Старая", hidden: true, order: 5), Self.row("card", "Карта", order: 10)]
        var sent: [(String, AccountChange)] = []
        var answers: [Result<RecordAccount, RecordsFailure>] = [
            .success(RecordAccount(id: "card", name: "Humo", currency: "UZS")),
            .failure(.refused),
        ]
        let model = AccountsModel(
            read: { stored },
            add: { _ in .failure(.refused) },
            change: { id, change in
                sent.append((id, change))
                return answers.removeFirst()
            }
        )
        await model.load()
        #expect(model.rows.map(\.id) == ["card", "old"])
        #expect(!model.canHide("card"))
        #expect(model.canHide("old"))

        #expect(await model.apply("card", AccountChange(name: "Humo")))
        #expect(sent.first?.0 == "card")
        #expect(model.account("card")?.name == "Humo")

        // The copy has not caught up yet
        await model.load()
        #expect(model.account("card")?.name == "Humo")
        // Now it has
        stored[1] = Self.row("card", "Humo", order: 10, balance: 500)
        await model.load()
        #expect(model.account("card")?.balanceMinor == 500)

        #expect(!(await model.apply("card", AccountChange(name: "Старая"))))
        #expect(model.problem != nil)
    }

    @Test("новый счёт сразу в списке, с введённым остатком")
    func create() async throws {
        let model = AccountsModel(
            read: { [Self.row("card", "Карта", order: 10)] },
            add: { account in .success(RecordAccount(id: "cash", name: account.name, currency: account.currency)) },
            change: { _, _ in .failure(.refused) }
        )
        await model.load()
        #expect(await model.create(NewAccount(kind: "cash", name: "Наличные", currency: "USD", openingBalanceMinor: 5_000)))
        let added = try #require(model.account("cash"))
        #expect(added.kind == "cash")
        #expect(added.currency == "USD")
        #expect(added.balanceMinor == 5_000)
        #expect(model.rows.map(\.id) == ["card", "cash"])
        #expect(model.canHide("card"))
    }

    @Test("имя и остаток — как их примет сервер")
    func cleaning() {
        #expect(NewAccount.clean("  Humo   карта ") == "Humo карта")
        #expect(NewAccount.clean("   ") == nil)
        #expect(NewAccount.clean(String(repeating: "а", count: 41)) == nil)
        #expect(NewAccount.minor("") == 0)
        #expect(NewAccount.minor("1 250 000") == 125_000_000)
        #expect(NewAccount.minor("-300") == -30_000)
        #expect(NewAccount.minor("abc") == nil)
    }
}

@Suite("Клиент записей: счета")
struct AccountsClientTests {
    private let base = "https://kapelka-pc.example-tailnet.ts.net"

    private func client(_ replies: [FakeTransport.Reply]) -> (RecordsClient, FakeTransport) {
        let transport = FakeTransport(replies)
        let settings = TestSettings()
        return (RecordsClient(configuration: { settings.recordsAccess }, transport: transport), transport)
    }

    @Test("новый счёт: POST /api/accounts с видом, валютой и остатком")
    func add() async throws {
        let answer = #"{"success":true,"data":{"id":"a1","name":"Humo","kind":"card","currency":"UZS","openingBalanceMinor":100,"openingDate":"2026-12-07","openingAt":null,"isHidden":false,"sortOrder":20,"userId":"u"}}"#
        let (client, transport) = client([.http(201, body: answer)])
        let added = try await client.addAccount(NewAccount(kind: "card", name: "Humo", currency: "UZS", openingBalanceMinor: 100))
        #expect(added.id == "a1")
        let request = try #require(await transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "\(base)/api/accounts")
        let body = try #require(request.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: Any] })
        #expect(body["name"] as? String == "Humo")
        #expect(body["kind"] as? String == "card")
        #expect(body["currency"] as? String == "UZS")
        #expect(body["openingBalanceMinor"] as? Int == 100)
        #expect(body.count == 4)
    }

    @Test("скрыть: PATCH /api/accounts/:id только с isHidden; 409 — «сервер не принял»")
    func change() async throws {
        let (client, transport) = client([.http(409, body: #"{"success":false,"error":{"code":"CONFLICT","message":"x"}}"#)])
        await #expect(throws: RecordsFailure.refused) {
            try await client.changeAccount("a1", AccountChange(isHidden: true))
        }
        let request = try #require(await transport.requests.first)
        #expect(request.httpMethod == "PATCH")
        #expect(request.url?.absoluteString == "\(base)/api/accounts/a1")
        let body = try #require(request.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: Any] })
        #expect(body["isHidden"] as? Bool == true)
        #expect(body.count == 1)
    }
}
