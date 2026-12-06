import Foundation
import Testing
@testable import Kapelka

/// The one records route the app still reads itself (#483): the accounts for «Карты → счета», with the session of the
/// sign-in through the bot (#454).
@Suite("Клиент записей: запросы")
struct RecordsClientTests {
    private let base = "https://kapelka-pc.example-tailnet.ts.net"

    private func client(
        _ replies: [FakeTransport.Reply],
        settings: TestSettings = TestSettings(),
        ended: Sessions = Sessions()
    ) -> (RecordsClient, FakeTransport) {
        let transport = FakeTransport(replies)
        let client = RecordsClient(
            configuration: { settings.recordsAccess },
            transport: transport,
            signedOut: { ended.add($0) }
        )
        return (client, transport)
    }

    @Test("счета: GET /api/accounts с сессией входа, без токена")
    func accounts() async throws {
        let (client, transport) = client([.http(200, body: RecordsReply.accounts([]))])
        #expect(try await client.accounts().isEmpty)

        let request = try #require(await transport.requests.first)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.absoluteString == "\(base)/api/accounts")
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(TestSettings.session)")
        #expect(request.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == nil)
        #expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
        #expect(request.httpBody == nil)
        #expect(request.timeoutInterval == RecordsClient.timeout)
    }

    @Test("новая категория: POST /api/categories с сессией; ответ — категория для копии (#711)")
    func addCategory() async throws {
        let answer = #"{"success":true,"data":{"id":"wife","userId":"u","type":"expense","name":"Жена","color":"rose","isHidden":false,"isOther":false,"sortOrder":90,"presetKey":null,"parentId":"family"}}"#
        let (client, transport) = client([.http(201, body: answer)])
        let added = try await client.addCategory(NewCategory(type: .expense, name: "Жена", color: "rose", parentId: "family"))
        #expect(added.id == "wife")
        #expect(added.parentId == "family")
        #expect(added.sortOrder == 90)

        let request = try #require(await transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "\(base)/api/categories")
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(TestSettings.session)")
        let body = try #require(request.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: String] })
        #expect(body == ["type": "expense", "name": "Жена", "color": "rose", "parentId": "family"])
    }

    @Test("новая категория без родителя — parentId не уходит; 409 — «сервер не принял запрос»")
    func addTopCategory() async throws {
        let (client, transport) = client([.http(409, body: #"{"success":false,"error":{"code":"CONFLICT","message":"x"}}"#)])
        await #expect(throws: RecordsFailure.refused) {
            try await client.addCategory(NewCategory(type: .income, name: "Аренда", color: "sky", parentId: nil))
        }
        let request = try #require(await transport.requests.first)
        let body = try #require(request.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: String] })
        #expect(body["parentId"] == nil)
    }

    @Test("без входа — запрос не уходит, «нужно войти»")
    func signedOut() async throws {
        let transport = FakeTransport()
        let client = RecordsClient(
            configuration: { RecordsAccess(baseURL: TestSettings.address, session: nil, account: nil) },
            transport: transport
        )
        await #expect(throws: RecordsFailure.signedOut) { try await client.accounts() }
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
        let (client, _) = client([reply], ended: ended)
        await #expect(throws: RecordsFailure.signedOut) { try await client.accounts() }
        #expect(ended.value == [TestSettings.session])
    }

    @Test("403 AUTHORIZATION_ERROR — не выход: сессия остаётся (#467)")
    func otherAccountsRecord() async throws {
        let ended = Sessions()
        let (client, _) = client([OperationReply.otherAccountsRecord], ended: ended)
        await #expect(throws: RecordsFailure.refused) { try await client.accounts() }
        #expect(ended.value.isEmpty)
    }

    @Test("нет адреса — запрос не уходит, «укажите адрес»")
    func notConfigured() async throws {
        let (client, transport) = client([], settings: TestSettings(configured: false))
        await #expect(throws: RecordsFailure.notConfigured) { try await client.accounts() }
        #expect(await transport.requests.isEmpty)
    }
}

/// The sessions the client said ended, in order.
final class Sessions: @unchecked Sendable {
    private let lock = NSLock()
    private var sessions: [String] = []

    var value: [String] { lock.withLock { sessions } }

    func add(_ session: String) {
        lock.withLock { sessions.append(session) }
    }
}
