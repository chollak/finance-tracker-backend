import Foundation
import Testing
@testable import Kapelka

/// The records routes as the client calls them (FT-219), with the session of the sign-in through the bot (#454).
@Suite("Клиент записей: запросы")
struct RecordsClientTests {
    private let base = "https://kapelka-pc.example-tailnet.ts.net"
    private let id = "3f1c0d2e-7a4b-4c55-9d8e-2a6f1b3c4d5e"

    @Test("первая страница: GET /api/transactions?limit=50, с сессией входа, без токена")
    func firstPage() async throws {
        let harness = try RecordsHarness(transport: FakeTransport([.http(200, body: RecordsReply.page([]))]))
        _ = try await harness.client.page()

        let request = try #require(await harness.transport.requests.first)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.absoluteString == "\(base)/api/transactions?limit=50")
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(TestSettings.session)")
        #expect(request.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == nil)
        #expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
        #expect(request.httpBody == nil)
        #expect(request.timeoutInterval == RecordsClient.timeout)
    }

    @Test("следующая страница — с курсором прошлой")
    func nextPage() async throws {
        let harness = try RecordsHarness(transport: FakeTransport([.http(200, body: RecordsReply.page([]))]))
        _ = try await harness.client.page(after: "WyIyMDI2LTEwLTE2Iiwi_-x", limit: 20)

        let request = try #require(await harness.transport.requests.first)
        #expect(request.url?.absoluteString == "\(base)/api/transactions?cursor=WyIyMDI2LTEwLTE2Iiwi_-x&limit=20")
    }

    @Test("категории: GET /api/categories")
    func categories() async throws {
        let harness = try RecordsHarness(transport: FakeTransport([.http(200, body: RecordsReply.categories([]))]))
        #expect(try await harness.client.categories().isEmpty)

        let request = try #require(await harness.transport.requests.first)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.absoluteString == "\(base)/api/categories")
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(TestSettings.session)")
        #expect(request.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == nil)
    }

    @Test("счета: GET /api/accounts — ради имени счёта в строке")
    func accounts() async throws {
        let harness = try RecordsHarness(transport: FakeTransport([.http(200, body: RecordsReply.accounts([]))]))
        #expect(try await harness.client.accounts().isEmpty)

        let request = try #require(await harness.transport.requests.first)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.absoluteString == "\(base)/api/accounts")
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(TestSettings.session)")
        #expect(request.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == nil)
        #expect(request.httpBody == nil)
    }

    @Test("удалить: DELETE /api/transactions/:id")
    func delete() async throws {
        let harness = try RecordsHarness(transport: FakeTransport([.http(200, body: RecordsReply.deleted(id))]))
        try await harness.client.delete(id)

        let request = try #require(await harness.transport.requests.first)
        #expect(request.httpMethod == "DELETE")
        #expect(request.url?.absoluteString == "\(base)/api/transactions/\(id)")
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(TestSettings.session)")
        #expect(request.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == nil)
        #expect(request.httpBody == nil)
    }

    @Test("вернуть: POST /api/transactions/:id/restore")
    func restore() async throws {
        let harness = try RecordsHarness(transport: FakeTransport([.http(200, body: RecordsReply.one(RecordsReply.record()))]))
        _ = try await harness.client.restore(id)

        let request = try #require(await harness.transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "\(base)/api/transactions/\(id)/restore")
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(TestSettings.session)")
        #expect(request.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == nil)
    }

    @Test("сменить категорию: PUT /api/transactions/:id и в теле только categoryId")
    func setCategory() async throws {
        let harness = try RecordsHarness(transport: FakeTransport([.http(200, body: RecordsReply.one(RecordsReply.record()))]))
        _ = try await harness.client.setCategory("cat-food", of: id)

        let request = try #require(await harness.transport.requests.first)
        #expect(request.httpMethod == "PUT")
        #expect(request.url?.absoluteString == "\(base)/api/transactions/\(id)")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(TestSettings.session)")
        #expect(request.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == nil)
        let body = try JSONSerialization.jsonObject(with: try #require(request.httpBody)) as? [String: String]
        #expect(body == ["categoryId": "cat-food"])
    }

    @Test("id записи — один сегмент пути: «/» и «..» не уводят на другой маршрут")
    func idIsOnePathSegment() async throws {
        let harness = try RecordsHarness(transport: FakeTransport([.http(200, body: RecordsReply.deleted("x"))]))
        try await harness.client.delete("../accounts")

        let request = try #require(await harness.transport.requests.first)
        #expect(request.url?.absoluteString == "\(base)/api/transactions/..%2Faccounts")
    }

    @Test("без входа — запрос не уходит, «нужно войти»")
    func signedOut() async throws {
        let transport = FakeTransport()
        let client = RecordsClient(
            configuration: { RecordsAccess(baseURL: TestSettings.address, session: nil, account: nil) },
            transport: transport
        )
        await #expect(throws: RecordsFailure.signedOut) { try await client.page() }
        await #expect(throws: RecordsFailure.signedOut) { try await client.delete(id) }
        #expect(await transport.requests.isEmpty)
    }

    @Test(
        "401 и 403 ACCESS_NOT_ALLOWED — сессия кончилась: клиент говорит приложению, с какой сессией ушёл запрос",
        arguments: [
            FakeTransport.Reply.http(401, body: #"{"success":false,"error":"Authentication required"}"#),
            .http(403, body: #"{"success":false,"error":"This Telegram account has no access","code":"ACCESS_NOT_ALLOWED"}"#),
        ]
    )
    func sessionEnded(reply: FakeTransport.Reply) async throws {
        let ended = Sessions()
        let client = RecordsClient(
            configuration: { TestSettings().recordsAccess },
            transport: FakeTransport([reply]),
            signedOut: { ended.add($0) }
        )
        await #expect(throws: RecordsFailure.signedOut) { try await client.page() }
        #expect(ended.value == [TestSettings.session])
    }

    /// What the server answers for a record of another account: `ErrorFactory.authorization` through
    /// `handleControllerError` (`verifyResourceOwnership`).
    @Test("403 AUTHORIZATION_ERROR на чужую запись — не выход: сессия остаётся (#467)")
    func otherAccountsRecord() async throws {
        let ended = Sessions()
        let client = RecordsClient(
            configuration: { TestSettings().recordsAccess },
            transport: FakeTransport([OperationReply.otherAccountsRecord]),
            signedOut: { ended.add($0) }
        )
        await #expect(throws: RecordsFailure.refused) { try await client.delete(id) }
        #expect(ended.value.isEmpty)
    }

    @Test("нет адреса — запрос не уходит, «укажите адрес»")
    func notConfigured() async throws {
        let harness = try RecordsHarness(settings: TestSettings(configured: false))
        let client = harness.client

        await #expect(throws: RecordsFailure.notConfigured) { try await client.page() }
        await #expect(throws: RecordsFailure.notConfigured) { try await client.categories() }
        await #expect(throws: RecordsFailure.notConfigured) { try await client.accounts() }
        await #expect(throws: RecordsFailure.notConfigured) { try await client.delete(id) }
        await #expect(throws: RecordsFailure.notConfigured) { try await client.restore(id) }
        await #expect(throws: RecordsFailure.notConfigured) { try await client.setCategory("cat-food", of: id) }
        #expect(await harness.transport.requests.isEmpty)
    }
}

/// The sessions the client said ended, in order.
private final class Sessions: @unchecked Sendable {
    private let lock = NSLock()
    private var sessions: [String] = []

    var value: [String] { lock.withLock { sessions } }

    func add(_ session: String) {
        lock.withLock { sessions.append(session) }
    }
}
