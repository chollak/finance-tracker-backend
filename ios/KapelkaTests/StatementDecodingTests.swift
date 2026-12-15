import Foundation
import Testing
@testable import Kapelka

/// The answers of `/api/statements/*` (#628): a field or a value this build does not know never breaks them, and an
/// operation goes back to `/review` exactly as `/parse` gave it.
@Suite("Выписка: чтение ответов сервера")
struct StatementDecodingTests {
    @Test("операция: неизвестные поля и значения читаются и уходят обратно как были")
    func operationRoundTrip() throws {
        let json = StatementBodies.operation(
            "payme:0a1b2c3d4e5f60718293:1", source: "click", amount: 1_700_000, kind: "loan_payment",
            extra: #","originalAmount":5000.5,"originalCurrency":"KZT","future":{"a":[1,"b",null]}"#
        )
        let parsed = try StatementBodies.decode(ParsedStatement.self, data: StatementBodies.parsed(source: "click", [json]))
        let operation = try #require(parsed.operations.first)
        #expect(operation.source == "click")
        #expect(operation.kind == "loan_payment")
        #expect(operation.amountMinor == 1_700_000)
        #expect(!operation.isCredit)
        #expect(operation.day == "2026-11-21")
        #expect(StatementText.title(of: operation) == "DEMO MARKET")

        let sent = try JSONEncoder().encode(operation)
        let back = try JSONSerialization.jsonObject(with: sent) as? NSDictionary
        let original = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? NSDictionary
        #expect(back == original)
        // An integer stays an integer: the server checks `Number.isSafeInteger`
        #expect(String(decoding: sent, as: UTF8.self).contains(#""amountMinor":1700000"#))
    }

    @Test("операция без id, времени или суммы выпадает, остальные на месте; предупреждения считаются")
    func lossyOperations() throws {
        let broken = #"{"source":"tbc","cardLast4":"4821","amountMinor":100}"#
        let zero = StatementBodies.operation("tbc:2", amount: 0)
        let json = StatementBodies.parsed(
            [StatementBodies.operation("tbc:1"), broken, zero, StatementBodies.operation("tbc:3", card: nil)],
            warnings: #"[{"row":9,"code":"no_amount"},{"row":"x"},{"row":12,"code":"no_future"}]"#
        )
        let parsed = try StatementBodies.decode(ParsedStatement.self, data: json)
        #expect(parsed.operations.map(\.externalId) == ["tbc:1", "tbc:3"])
        #expect(parsed.operations.last?.cardLast4 == nil)
        #expect(parsed.warnings == [StatementWarning(row: 9, code: "no_amount"), StatementWarning(row: 12, code: "no_future")])
    }

    @Test("сверка: неизвестные причины, источники и поля читаются; битый элемент выпадает из своей группы")
    func review() throws {
        let deleted = #"{"operation":\#(StatementBodies.operation("tbc:1")),"accountId":"card","match":{"kind":"record","id":"r1","source":null,"by":"external_id"}}"#
        let bot = #"{"operation":\#(StatementBodies.operation("tbc:2")),"accountId":"card","match":{"kind":"record","id":"r2","source":"carrier_pigeon","by":"time","score":3}}"#
        let move = #"{"operation":\#(StatementBodies.operation("tbc:3")),"accountId":null,"match":{"kind":"move","id":"m1","source":null,"by":"day"}}"#
        let json = StatementBodies.review(
            already: [deleted, bot, move, #"{"accountId":"card"}"#],
            new: [StatementBodies.newItem(StatementBodies.operation("tbc:4"), category: StatementBodies.category("c1", "Кафе", sure: false)),
                  StatementBodies.newItem(StatementBodies.operation("tbc:5"), type: "gift", category: StatementBodies.category("c1", "Кафе"))],
            transfer: [StatementBodies.transferItem([StatementBodies.operation("tbc:6")], from: "card", to: "cash", amount: 50, reason: "teleport")],
            ask: [StatementBodies.askItem(StatementBodies.operation("tbc:7"), account: nil, reason: "new_reason")],
            skip: [#"{"operation":\#(StatementBodies.operation("tbc:8")),"reason":"moon_phase"}"#],
            summary: #"{"operations":8,"from":"2026-11-18","to":"2026-12-02","already":{"count":3,"debitMinor":10,"creditMinor":0,"sources":["apple_pay",null,"telegram"]},"new":{"count":1,"debitMinor":5},"later":{"count":9}}"#
        )
        let review = try StatementBodies.decode(StatementReview.self, data: json)
        #expect(review.already.count == 3)
        #expect(review.already[0].isDeletedSince)
        #expect(StatementText.found(review.already[0]) == "записано раньше, удалено")
        #expect(!review.already[1].isDeletedSince)
        #expect(StatementText.found(review.already[1]) == "carrier_pigeon")
        #expect(StatementText.found(review.already[2]) == "перемещение")
        #expect(review.new.map(\.operation.externalId) == ["tbc:4"])
        #expect(review.new.first?.category.sure == false)
        #expect(review.transfer.first?.reason == "teleport")
        #expect(review.ask.first?.reason == "new_reason")
        #expect(review.ask.first?.accountId == nil)
        #expect(StatementText.question("new_reason", credit: false) == "Что это?")
        #expect(review.skip.first?.reason == "moon_phase")
        #expect(review.summary.operations == 8)
        #expect(review.summary.already.sources == ["apple_pay", "telegram"])
        #expect(review.summary.new == StatementReview.Group(count: 1, debitMinor: 5))
        #expect(review.summary.ask == StatementReview.Group())
    }

    @Test("сверка без групп и итога — пустая, а не ошибка")
    func emptyReview() throws {
        let review = try StatementBodies.decode(StatementReview.self, data: #"{"data":{}}"#)
        #expect(review == StatementReview())
    }

    @Test("запись: итоги и счета; две части складываются, остаток счёта — из последней")
    func committed() throws {
        let first = try StatementBodies.decode(StatementCommitted.self, data: StatementBodies.committed(balance: 100))
        let second = try StatementBodies.decode(
            StatementCommitted.self, data: StatementBodies.committed(expense: 2, amount: 10, moves: 1, balance: 90)
        )
        #expect(first.expense == StatementCommitted.Total(count: 1, amountMinor: 1_864_000))
        #expect(first.accounts == [StatementCommitted.Account(id: "card", name: "Карта TBC", balanceMinor: 100)])
        let sum = first.adding(second)
        #expect(sum.expense == StatementCommitted.Total(count: 3, amountMinor: 1_864_010))
        #expect(sum.moves.count == 1)
        #expect(sum.writtenRecords == 3)
        #expect(sum.accounts.map(\.balanceMinor) == [90])
        let bare = try StatementBodies.decode(StatementCommitted.self, data: #"{"data":{"written":{"records":1},"accounts":[{"id":"x"}]}}"#)
        #expect(bare.writtenRecords == 1)
        #expect(bare.accounts.isEmpty)
    }

    @Test("корректировки, сделанные после записанных операций (#976): читаются; части складываются без повторов")
    func earlierAdjustments() throws {
        func body(_ adjustments: String) -> String {
            #"{"data":{"accounts":[{"id":"card","name":"Карта","currency":"UZS","balanceMinor":5,"earlierAdjustments":["#
                + adjustments + "]}]}}"
        }
        let first = try StatementBodies.decode(StatementCommitted.self, data: body(
            #"{"id":"a2","date":"2026-12-05","amountMinor":-1250000,"createdAt":"x"},{"id":"broken"}"#
        ))
        #expect(first.accounts.first?.earlierAdjustments == [
            StatementCommitted.EarlierAdjustment(id: "a2", date: "2026-12-05", amountMinor: -1_250_000),
        ])
        let second = try StatementBodies.decode(StatementCommitted.self, data: body(
            #"{"id":"a3","date":"2026-12-12","amountMinor":100,"createdAt":"x"},{"id":"a2","date":"2026-12-05","amountMinor":-1250000,"createdAt":"x"}"#
        ))
        #expect(first.adding(second).accounts.first?.earlierAdjustments.map(\.id) == ["a3", "a2"])
        // A server before #976
        let old = try StatementBodies.decode(StatementCommitted.self, data: StatementBodies.committed(balance: 1))
        #expect(old.accounts.first?.earlierAdjustments == [])
    }

    @Test("ответы с ошибкой: причина разбора, 409 с операцией, 413, чужой счёт, вход", arguments: [
        (400, #"{"success":false,"error":{"code":"STATEMENT_UNREADABLE","message":"x","context":{"reason":"unknown_format"}}}"#,
         StatementFailure.unreadable(reason: "unknown_format")),
        (400, #"{"success":false,"error":{"code":"STATEMENT_UNREADABLE","message":"x"}}"#, .unreadable(reason: nil)),
        (400, #"{"success":false,"error":{"code":"VALIDATION_ERROR","message":"x","context":{"field":"operations[0].kind"}}}"#, .refused),
        // #639: a hidden account or one not in сум — the user picks another, not «Сервер не принял запрос»
        (400, #"{"success":false,"error":{"code":"VALIDATION_ERROR","message":"x","context":{"field":"accountId"}}}"#, .accountUnusable),
        (400, #"{"success":false,"error":{"code":"VALIDATION_ERROR","message":"x","context":{"field":"currency"}}}"#, .accountUnusable),
        (400, #"{"success":false,"error":{"code":"VALIDATION_ERROR","message":"x","context":{"field":"moves[2].toAccountId"}}}"#, .accountUnusable),
        (400, #"{"success":false,"error":{"code":"VALIDATION_ERROR","message":"x","context":{"field":"moves[0].date"}}}"#, .refused),
        (409, StatementBodies.conflict("tbc:9", reason: "in_two_moves"), .conflict(reason: "in_two_moves", externalId: "tbc:9")),
        (409, #"{"success":false,"error":{"code":"CONFLICT","message":"x"}}"#, .refused),
        (413, #"{"success":false,"error":"Payload too large","code":"PAYLOAD_TOO_LARGE"}"#, .tooLarge),
        (404, #"{"success":false,"error":{"code":"NOT_FOUND","message":"x","context":{"resource":"account"}}}"#, .accountGone),
        (404, "<html>Not found</html>", .later(.noAnswer)),
        (401, #"{"success":false,"error":"No session","code":"UNAUTHORIZED"}"#, .signedOut),
        (403, #"{"success":false,"error":{"code":"ACCESS_NOT_ALLOWED","message":"x"}}"#, .signedOut),
        (429, "", .later(.busy)),
        (502, "", .later(.noAnswer)),
    ])
    func failures(status: Int, body: String, expected: StatementFailure) {
        #expect(StatementClient.failure(status: status, body: Data(body.utf8)) == expected)
    }

    @Test("запросы: файл как есть и сессия; сверка — операции как пришли и карты; больше 5 МБ не уходит")
    func requests() async throws {
        let operation = StatementBodies.operation("tbc:1", kind: "brand_new")
        let transport = FakeTransport([
            .http(200, body: StatementBodies.parsed([operation])),
            .http(200, body: StatementBodies.review()),
        ])
        let settings = TestSettings()
        let ended = Sessions()
        let client = StatementClient(configuration: { settings.recordsAccess }, transport: transport, signedOut: { ended.add($0) })
        let file = Data("PK\u{3}\u{4}".utf8)
        let parsed = try await client.parse(file)
        _ = try await client.review(operations: parsed.operations, cards: ["4821": "card", "0937": "uzcard"])

        let requests = await transport.requests
        #expect(requests.map { $0.url?.path() } == ["/api/statements/parse", "/api/statements/review"])
        #expect(requests.allSatisfy { $0.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(TestSettings.session)" })
        #expect(requests.allSatisfy { $0.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == nil })
        #expect(requests[0].httpBody == file)
        #expect(requests[0].value(forHTTPHeaderField: "Content-Type") == "application/octet-stream")
        let body = try #require(try JSONSerialization.jsonObject(with: (requests[1].httpBody ?? Data())) as? [String: Any])
        let sent = try #require(body["operations"] as? [NSDictionary])
        let original = try #require(try JSONSerialization.jsonObject(with: Data(operation.utf8)) as? NSDictionary)
        #expect(sent == [original])
        let cards = try #require(body["cards"] as? [[String: String]])
        #expect(cards == [["cardLast4": "0937", "accountId": "uzcard"], ["cardLast4": "4821", "accountId": "card"]])

        await #expect(throws: StatementFailure.tooLarge) {
            try await client.parse(Data(count: StatementClient.fileLimit + 1))
        }
        #expect(await transport.requests.count == 2)
        #expect(ended.value.isEmpty)
    }
}
