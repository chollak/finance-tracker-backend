import Foundation
import Testing
@testable import Kapelka

/// A quick chip's expense in the queue (#655): `POST /api/quick-capture/record` with its fields, in the balances and
/// «Записи» at once while it waits, «Отменить» takes it out; the card «Последняя фраза» and the rows of the sheet are
/// about phrases.
@Suite("Готовая запись чипа в очереди (#655)")
struct ReadyRecordQueueTests {
    private static let offline = FakeTransport.Reply.failure(.notConnectedToInternet)

    private static let coffee = ReadyRecord(
        amountMinor: 2_500_000, currency: "UZS", type: .expense, categoryId: CopyFixtures.cafe, note: "Кофе",
        accountId: CopyFixtures.card, categoryName: "Кафе"
    )

    @Test("уходит на /record полями записи, с clientId и временем нажатия")
    func sentAsRecord() async throws {
        let harness = try QueueHarness()
        let queue = harness.makeQueue()
        let capture = try await queue.addRecord(Self.coffee)
        await queue.flush()

        let request = try #require(await harness.transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path() == "/api/quick-capture/record")
        #expect(request.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == TestSettings.token)
        let data = try #require(request.httpBody)
        let body = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(body.keys.sorted() == ["accountId", "amountMinor", "capturedAt", "categoryId", "clientId", "currency", "note", "type"])
        #expect(body["amountMinor"] as? Int == 2_500_000)
        #expect(body["categoryId"] as? String == CopyFixtures.cafe)
        #expect(body["type"] as? String == "expense")
        #expect(body["clientId"] as? String == capture.clientId.uuidString.lowercased())
        #expect(capture.text == "Кофе · \(MoneyText.format(minor: 2_500_000, currency: "UZS"))")
    }

    @Test("без счёта уходит без accountId: сервер берёт счёт по умолчанию")
    func withoutAccount() async throws {
        let harness = try QueueHarness()
        let queue = harness.makeQueue()
        _ = try await queue.addRecord(ReadyRecord(
            amountMinor: 450, currency: "USD", type: .expense, categoryId: "cat", note: "", accountId: nil, categoryName: "Кафе"
        ))
        await queue.flush()

        #expect(try await harness.transport.bodyKeys().first?.contains("accountId") == false)
    }

    @Test("ждёт без связи — уже в «Записях» и в копии; «Отменить» убирает его из очереди")
    func shownWhileWaiting() async throws {
        let harness = try OfflineHarness(phrases: [Self.offline])
        try await harness.seeded()

        let capture = try await harness.queue.addRecord(Self.coffee)
        await harness.queue.flush()

        let records = try await harness.copy.records()
        let waiting = try #require(records.first)
        #expect(waiting.id == CopyRecord.queuedId(capture.clientId))
        #expect(waiting.amountMinor == 2_500_000)
        #expect(waiting.categoryId == CopyFixtures.cafe)
        #expect(records.count == 2)
        #expect(try await harness.copy.record(waiting.id)?.description == "Кофе")

        try await harness.copy.unwrite(capture.clientId)

        #expect(try await harness.copy.records().map(\.id) == ["rec-1"])
        #expect(await harness.queue.state().captures.isEmpty)
    }

    @Test("ждущую запись не править: она ещё не на сервере")
    func waitingNotEditable() async throws {
        let harness = try OfflineHarness(phrases: [Self.offline])
        try await harness.seeded()
        let capture = try await harness.queue.addRecord(Self.coffee)

        await #expect(throws: CopyEditFailure.notEditable) {
            try await harness.copy.edit(CopyRecord.queuedId(capture.clientId), [.description: .string("латте")])
        }
    }

    @Test("карточка «Последняя фраза» и строки листа — о фразах: ждущий чип там не появляется")
    func phrasesOnly() throws {
        let now = Date(timeIntervalSince1970: 1_793_266_325)
        var state = QueueState()
        state.captures = [Capture(
            clientId: UUID(), text: Self.coffee.line, capturedAt: now, timeZoneIdentifier: "Asia/Tashkent", record: Self.coffee
        )]
        let context = LastPhrase.Context(configured: true, now: now, calendar: .current)

        #expect(LastPhrase.of(state, context) == nil)
        #expect(CaptureRow.needingAttention(state.captures, sendingId: nil, now: now, calendar: .current).isEmpty)
        #expect(QueueStatus.awaitingAmounts(state) == 0)
    }
}
