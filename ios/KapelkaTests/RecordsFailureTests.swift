import Foundation
import Testing
@testable import Kapelka

/// What each answer of the records routes means for the screen (FT-219, «ответы»): 401 and 403 `ACCESS_NOT_ALLOWED` —
/// «нужно войти» (the session of the sign-in, #454; any other 403 is a refusal, #467); 404 on delete or edit — «запись уже удалена»; the rest in the words of the card on «Записать» (#282):
/// no network — «нет связи», timeout and 5xx — «сервер не ответил», 429 — «сервер просит подождать».
@Suite("Клиент записей: ответы")
struct RecordsFailureTests {
    private let id = "3f1c0d2e-7a4b-4c55-9d8e-2a6f1b3c4d5e"

    /// Every call of the client, the same server answer for each. Plain `throws`: a typed-throws function type needs
    /// the runtime of iOS 18, and the app runs on 17.
    /// Since #483 «Записи» read the copy and edit through the queue: the accounts of the settings are the client's one
    /// route; the queue's operations read their answers with `RecordsClient.failure` too (`OperationClient`).
    private static let calls: [(String, @Sendable (RecordsClient) async throws -> Void)] = [
        ("accounts", { client in _ = try await client.accounts() }),
    ]

    @Test(
        "401 и 403 ACCESS_NOT_ALLOWED — сессии нет: «нужно войти»",
        arguments: [
            FakeTransport.Reply.http(401, body: ServerReply.invalidToken),
            .http(403, body: #"{"success":false,"error":"This Telegram account has no access","code":"ACCESS_NOT_ALLOWED"}"#),
        ]
    )
    func signedOut(reply: FakeTransport.Reply) async throws {
        for (name, call) in Self.calls {
            let failure = try await failure(of: call, answering: reply)
            #expect(failure == .signedOut, "\(name)")
        }
        #expect(RecordsFailure.signedOut.message == "Войдите через Telegram во вкладке «Записи»")
    }

    /// The server answers 403 `AUTHORIZATION_ERROR` for a record of another account (`verifyResourceOwnership` →
    /// `ErrorFactory.authorization`) — one left in the copy of the account before — `ACCESS_DENIED` for another
    /// `userId` (`authMiddleware`) and 403 for an admin route: the session is fine, the request is not (#467).
    @Test(
        "другой 403 — не выход: «сервер не принял запрос»",
        arguments: [
            OperationReply.otherAccountsRecord,
            FakeTransport.Reply.http(403, body: #"{"success":false,"error":"Access denied","code":"ACCESS_DENIED"}"#),
            .http(403, body: #"{"success":false,"error":"Admin access required","code":"ADMIN_REQUIRED"}"#),
            .http(403, body: #"{"success":false,"error":"Shortcut capture is disabled","code":"SHORTCUT_CAPTURE_DISABLED"}"#),
            .http(403, body: ""),
        ]
    )
    func otherForbidden(reply: FakeTransport.Reply) async throws {
        for (name, call) in Self.calls {
            let failure = try await failure(of: call, answering: reply)
            #expect(failure == .refused, "\(name)")
        }
    }

    @Test(
        "нет сети или не находится имя ПК (Tailscale выключен) — «Нет связи»",
        arguments: [
            FakeTransport.Reply.failure(.notConnectedToInternet),
            .failure(.networkConnectionLost),
            .failure(.dataNotAllowed),
            .failure(.internationalRoamingOff),
            .failure(.cannotFindHost),
            .failure(.dnsLookupFailed),
        ]
    )
    func offline(reply: FakeTransport.Reply) async throws {
        for (name, call) in Self.calls {
            let failure = try await failure(of: call, answering: reply)
            #expect(failure == .later(.offline), "\(name)")
        }
        #expect(RecordsFailure.later(.offline).message == "Нет связи — попробуйте позже")
        #expect(RecordsFailure.later(.offline).reason == "нет связи")
    }

    @Test(
        "сервер не ответил или ответил ошибкой — таймаут (ПК спит), 5xx, 408, перенаправление — «Сервер не ответил»",
        arguments: [
            FakeTransport.Reply.failure(.timedOut),
            .failure(.cannotConnectToHost),
            .failure(.secureConnectionFailed),
            .http(500, body: #"{"success":false,"error":{"code":"INTERNAL_ERROR","message":"x"}}"#),
            .http(502, body: "Bad Gateway"),
            .http(503, body: ""),
            .http(408, body: ""),
            .http(302, body: "", headers: ["Location": "https://login.example.com"]),
        ]
    )
    func noAnswer(reply: FakeTransport.Reply) async throws {
        for (name, call) in Self.calls {
            let failure = try await failure(of: call, answering: reply)
            #expect(failure == .later(.noAnswer), "\(name)")
        }
        #expect(RecordsFailure.later(.noAnswer).message == "Сервер не ответил — попробуйте позже")
        #expect(RecordsFailure.later(.noAnswer).reason == "сервер не ответил")
    }

    @Test("429 — «Сервер просит подождать»")
    func busy() async throws {
        let reply = FakeTransport.Reply.http(429, body: ServerReply.rateLimited, headers: ["Retry-After": "60"])
        for (name, call) in Self.calls {
            let failure = try await failure(of: call, answering: reply)
            #expect(failure == .later(.busy), "\(name)")
        }
        #expect(RecordsFailure.later(.busy).message == "Сервер просит подождать — попробуйте позже")
        #expect(RecordsFailure.later(.busy).reason == "сервер просит подождать")
    }

    @Test(
        "коды URLError разбирает функция очереди (QueueWait.of): что карточка «Записать», то и «Записи»",
        arguments: [
            URLError.Code.notConnectedToInternet, .networkConnectionLost, .dataNotAllowed, .internationalRoamingOff,
            .cannotFindHost, .dnsLookupFailed, .timedOut, .cannotConnectToHost, .secureConnectionFailed, .cancelled,
            .badServerResponse, .unknown,
        ]
    )
    func sameCodesAsTheQueue(code: URLError.Code) async throws {
        let failure = try await failure(of: { client in _ = try await client.accounts() }, answering: .failure(code))
        #expect(failure == .later(QueueWait.of(URLError(code))))
    }

    @Test("2xx не от Kapelka (страница входа в Wi-Fi) — «Сервер не ответил»")
    func foreignSuccess() async throws {
        for (name, call) in Self.calls {
            let failure = try await failure(of: call, answering: .http(200, body: "<html>Wi-Fi login</html>"))
            #expect(failure == .later(.noAnswer), "\(name)")
        }
    }

    @Test("404 «запись не найдена» на удаление, возврат, смену категории и «Да, верно» — «запись уже удалена»")
    func recordGone() {
        let body = Data(RecordsReply.recordNotFound(id).utf8)
        #expect(RecordsClient.failure(status: 404, body: body, editsRecord: true) == .recordGone)
        #expect(RecordsFailure.recordGone.message == "Запись уже удалена")
    }

    @Test("404 «категория не найдена» на смену категории — не «запись удалена»: запись жива, устарел список категорий")
    func categoryGone() {
        let body = Data(RecordsReply.categoryNotFound("cat-x").utf8)
        #expect(RecordsClient.failure(status: 404, body: body, editsRecord: true) == .categoryGone)
        #expect(RecordsFailure.categoryGone.message == "Категории уже нет")
    }

    @Test(
        "сервер до #359 — без context.resource: по-старому, по началу текста",
        arguments: [
            ("Transaction not found: r1", RecordsFailure.recordGone),
            ("Category not found: cat-x", .categoryGone),
        ]
    )
    func legacyNotFound(message: String, expected: RecordsFailure) {
        let body = Data(RecordsReply.legacyNotFound(message).utf8)
        #expect(RecordsClient.failure(status: 404, body: body, editsRecord: true) == expected)
    }

    @Test(
        "context.resource решает, а не текст (#359): другой текст — то же, чужой ресурс — «Сервер не ответил»",
        arguments: [
            ("transaction", "Запись не найдена", RecordsFailure.recordGone),
            ("category", "Категория не найдена", .categoryGone),
            ("account", "Transaction not found: r1", .later(.noAnswer)),
            ("route", "Category not found: cat-x", .later(.noAnswer)),
        ]
    )
    func resourceDecides(resource: String, message: String, expected: RecordsFailure) {
        let body = Data(RecordsReply.notFound(resource: resource, message: message).utf8)
        #expect(RecordsClient.failure(status: 404, body: body, editsRecord: true) == expected)
    }

    @Test(
        "404 не от записи — нет такого маршрута, прокси, чужая страница — «Сервер не ответил», запись не считается удалённой",
        arguments: [
            FakeTransport.Reply.http(404, body: RecordsReply.routeNotFound),
            .http(404, body: "Not Found"),
            .http(404, body: ""),
        ]
    )
    func foreignNotFound(reply: FakeTransport.Reply) async throws {
        for (name, call) in Self.calls {
            let failure = try await failure(of: call, answering: reply)
            #expect(failure == .later(.noAnswer), "\(name)")
        }
    }

    @Test(
        "400 и другие 4xx — сервер ответил отказом: «Сервер не принял запрос», не «Нет связи»",
        arguments: [
            FakeTransport.Reply.http(400, body: RecordsReply.categoryTypeMismatch),
            .http(400, body: "bad"),
            .http(409, body: ""),
            .http(422, body: #"{"success":false,"error":{"code":"BUSINESS_LOGIC_ERROR","message":"x"}}"#),
        ]
    )
    func refused(reply: FakeTransport.Reply) async throws {
        for (name, call) in Self.calls {
            let failure = try await failure(of: call, answering: reply)
            #expect(failure == .refused, "\(name)")
        }
        #expect(RecordsFailure.refused.message == "Сервер не принял запрос")
        #expect(RecordsFailure.refused.reason == "сервер не принял запрос")
    }

    @Test("коротко, с заглавной — подпись над списком и экран без кэша")
    func titles() {
        #expect(RecordsFailure.later(.offline).title == "Нет связи")
        #expect(RecordsFailure.later(.noAnswer).title == "Сервер не ответил")
        #expect(RecordsFailure.later(.busy).title == "Сервер просит подождать")
        #expect(RecordsFailure.refused.title == "Сервер не принял запрос")
        #expect(RecordsFailure.signedOut.title == "Нужно войти")
    }

    @Test("значок причины — как у карточки «Записать»: Wi-Fi только без связи, ключ у токена")
    func symbols() {
        #expect(RecordsFailure.later(.offline).systemImage == "wifi.slash")
        #expect(RecordsFailure.later(.noAnswer).systemImage == "clock")
        #expect(RecordsFailure.later(.busy).systemImage == "hourglass")
        #expect(RecordsFailure.signedOut.systemImage == "person.crop.circle.badge.exclamationmark")
        #expect(RecordsFailure.notConfigured.systemImage == "gearshape")
        #expect(RecordsFailure.refused.systemImage == "xmark.circle")
        #expect(RecordsFailure.copyUnavailable.systemImage == "lock")
    }

    @Test("копия на телефоне закрыта до первой разблокировки — так и говорит (#483)")
    func copyUnavailable() {
        #expect(RecordsFailure.copyUnavailable.message
            == "Записи на телефоне пока закрыты — разблокируйте телефон и попробуйте ещё раз")
    }

    @Test("нет адреса — «укажите адрес сервера»")
    func notConfiguredMessage() {
        #expect(RecordsFailure.notConfigured.message == "Укажите адрес сервера в настройках Kapelka")
    }

    private func failure(
        of call: @Sendable (RecordsClient) async throws -> Void,
        answering reply: FakeTransport.Reply
    ) async throws -> RecordsFailure? {
        let settings = TestSettings()
        let client = RecordsClient(configuration: { settings.recordsAccess }, transport: FakeTransport([reply]))
        do {
            try await call(client)
            return nil
        } catch let failure as RecordsFailure {
            return failure
        }
    }
}
