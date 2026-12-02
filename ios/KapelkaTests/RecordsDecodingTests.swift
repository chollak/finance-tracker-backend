import Foundation
import Testing
@testable import Kapelka

/// The answers of `docs/pastel/api.md` the app still reads: a record as the server writes it (the tests build records
/// from it) and the accounts (FT-101) for «Карты → счета».
@Suite("Записи и счета из ответа сервера")
struct RecordsDecodingTests {
    @Test("старая запись без валюты, категории и счёта читается: сумы, пустые поля")
    func olderRecord() throws {
        let json = """
            {"id":"old","amountMinor":1800000,"amount":18000,"type":"expense","description":"такси",\
            "date":"2026-10-14T05:30:00.000Z","userId":"u","category":"Транспорт"}
            """
        let record = try JSONDecoder().decode(Record.self, from: Data(json.utf8))

        #expect(record.currency == "UZS")
        #expect(record.categoryId == nil)
        #expect(record.accountId == nil)
        #expect(record.merchant == nil)
        #expect(record.needsReview == false)
        #expect(record.createdAt == nil)
        #expect(record.date == "2026-10-14T05:30:00.000Z")
    }

    @Test("счета из api.md: id, название, валюта и «скрыт»; итог и курс не мешают")
    func accountsFromDocs() async throws {
        let transport = FakeTransport([.http(200, body: RecordsReply.accounts([
            RecordsReply.account(),
            RecordsReply.account(id: "acc-cash", name: "Наличные", isHidden: true),
            #"{"id":"acc-broken","kind":"card"}"#,
            RecordsReply.account(id: "acc-usd", name: "Доллары", currency: "USD"),
        ]))])
        let settings = TestSettings()
        let accounts = try await RecordsClient(configuration: { settings.recordsAccess }, transport: transport).accounts()

        #expect(accounts == [
            RecordAccount(id: "acc-card", name: "Карта", currency: "UZS"),
            RecordAccount(id: "acc-cash", name: "Наличные", currency: "UZS", isHidden: true),
            RecordAccount(id: "acc-usd", name: "Доллары", currency: "USD"),
        ])
    }

    @Test("плохой элемент посередине пропущен, следующий хороший — на месте")
    func badElementInTheMiddle() throws {
        let numbers = try JSONDecoder().decode(
            LossyList<Int>.self,
            from: Data(#"[1, "x", 2, null, {"a": [3]}, 3, [4], 4]"#.utf8)
        )
        #expect(numbers.elements == [1, 2, 3, 4])
    }
}
