import Foundation
import Testing
@testable import Kapelka

/// «Повторить» of a record (#663): the same record today — type, amount, currency, category, account, note, merchant —
/// as a ready record through the queue of the quick chips (#655): on screen at once, sent with a connection to
/// `POST /api/quick-capture/record` without a parse, «Отменить» on the bar, and one record however often it is sent.
@MainActor
@Suite("«Повторить» запись (#663)")
struct RecordRepeatTests {
    private static let offline = FakeTransport.Reply.failure(.notConnectedToInternet)

    private static let categories = [
        CopyFixtures.category(CopyFixtures.food, seq: 0, name: "Продукты"),
        CopyFixtures.category(CopyFixtures.salary, seq: 0, name: "Зарплата", type: .income),
    ]
    private static let accounts = [CopyFixtures.account(seq: 0)]

    // MARK: What is repeated

    @Test("та же запись: тип, сумма, валюта, категория, счёт, заметка и магазин")
    func sameRecord() throws {
        var record = CopyFixtures.record(
            "rec-1", seq: 0, amountMinor: 4_500, categoryId: CopyFixtures.food, description: "  кофе   с собой ",
            merchant: "KORZINKA 24"
        )
        record.currency = "USD"

        let ready = try #require(RecordRepeat.ready(record, categories: Self.categories, accounts: Self.accounts))

        #expect(ready == ReadyRecord(
            amountMinor: 4_500, currency: "USD", type: .expense, categoryId: CopyFixtures.food, note: "кофе с собой",
            accountId: CopyFixtures.card, categoryName: "Продукты", merchant: "KORZINKA 24"
        ))
    }

    @Test("доход повторяется доходом")
    func income() throws {
        let record = CopyFixtures.record("rec-1", seq: 0, type: .income, categoryId: CopyFixtures.salary, description: "Аванс")

        let ready = try #require(RecordRepeat.ready(record, categories: Self.categories, accounts: Self.accounts))

        #expect(ready.type == .income)
        #expect(ready.categoryId == CopyFixtures.salary)
    }

    @Test("счёта больше нет в копии — сервер возьмёт счёт по умолчанию; пустой магазин не уходит")
    func accountGone() throws {
        let record = CopyFixtures.record("rec-1", seq: 0, merchant: "  ", accountId: "acc-gone")

        let ready = try #require(RecordRepeat.ready(record, categories: Self.categories, accounts: Self.accounts))

        #expect(ready.accountId == nil)
        #expect(ready.merchant == nil)
    }

    @Test(
        "не предлагается: удалённая, без категории, категории нет, перевод, нулевая сумма",
        arguments: [
            CopyFixtures.record("rec-1", seq: 0, deletedAt: "2026-12-02T09:00:00.000Z"),
            CopyFixtures.record("rec-1", seq: 0, categoryId: nil),
            CopyFixtures.record("rec-1", seq: 0, categoryId: "cat-gone"),
            CopyFixtures.record("rec-1", seq: 0, categoryId: CopyFixtures.salary),
            { var record = CopyFixtures.record("rec-1", seq: 0); record.semanticType = "own_transfer"; return record }(),
            { var record = CopyFixtures.record("rec-1", seq: 0); record.isArchived = true; return record }(),
            CopyFixtures.record("rec-1", seq: 0, amountMinor: 0),
        ]
    )
    func notOffered(record: CopyRecord) {
        #expect(RecordRepeat.ready(record, categories: Self.categories, accounts: Self.accounts) == nil)
    }

    @Test("заметка и магазин длиннее 200 знаков обрезаются: сервер отказал бы целиком")
    func longNote() throws {
        let record = CopyFixtures.record("rec-1", seq: 0, description: String(repeating: "к", count: 250),
                                         merchant: String(repeating: "M", count: 250))

        let ready = try #require(RecordRepeat.ready(record, categories: Self.categories, accounts: Self.accounts))

        #expect(ready.note.count == 200)
        #expect(ready.merchant?.count == 200)
    }

    @Test("строка очереди и бара: заметка, без неё магазин, без него категория")
    func line() {
        let base = ReadyRecord(
            amountMinor: 2_500_000, currency: "UZS", type: .expense, categoryId: "c", note: "", accountId: nil,
            categoryName: "Продукты", merchant: "KORZINKA 24"
        )
        let sum = MoneyText.format(minor: 2_500_000, currency: "UZS")

        #expect(base.line == "KORZINKA 24 · \(sum)")
        #expect(ReadyRecord(
            amountMinor: 2_500_000, currency: "UZS", type: .expense, categoryId: "c", note: "", accountId: nil,
            categoryName: "Продукты"
        ).line == "Продукты · \(sum)")
    }

    // MARK: Through the queue

    private func list(_ harness: OfflineHarness) async -> RecordsList {
        let clock = harness.queues.clock
        let list = RecordsList(copy: harness.copy, now: { clock.now })
        await list.reload()
        return list
    }

    @Test("без связи: запись сегодня сразу в «Записях», бар «Записано» с «Отменить»; «Отменить» убирает её")
    func offlineAndUndo() async throws {
        let harness = try OfflineHarness(phrases: [Self.offline])
        try await harness.seeded([CopyFixtures.record("rec-1", seq: 0, description: "Хлеб", date: "2026-11-20")])
        let list = await list(harness)
        #expect(list.canRepeat("rec-1"))

        await list.repeatRecord("rec-1")

        let records = try await harness.copy.records()
        #expect(records.count == 2)
        let repeated = try #require(records.first)
        #expect(repeated.id.hasPrefix(CopyRecord.queuedPrefix))
        #expect(repeated.date == TashkentDay.of(harness.queues.clock.now))
        #expect(repeated.description == "Хлеб")
        #expect(repeated.amountMinor == 2_500_000)
        #expect(repeated.categoryId == CopyFixtures.food)
        #expect(repeated.accountId == CopyFixtures.card)
        #expect(list.record(id: repeated.id) != nil)
        #expect(list.notice?.written?.line == "Хлеб · \(MoneyText.format(minor: 2_500_000, currency: "UZS"))")

        await list.undoWritten()

        #expect(try await harness.copy.records().map(\.id) == ["rec-1"])
        #expect(await harness.queue.state().captures.isEmpty)
        #expect(list.notice == nil)
    }

    @Test("со связью уходит готовой записью на /record, а не фразой; после тайм-аута — тем же clientId, запись одна")
    func sentOnceAfterTimeout() async throws {
        let harness = try OfflineHarness(
            phrases: [.failure(.timedOut), .http(200, body: CaptureReplyBodies.coffee)]
        )
        try await harness.seeded([CopyFixtures.record("rec-1", seq: 0, merchant: "KORZINKA 24")])
        let list = await list(harness)

        await list.repeatRecord("rec-1")
        await harness.queue.flush()
        await harness.queue.flush()

        let requests = await harness.queues.transport.requests
        #expect(requests.count == 2)
        #expect(requests.allSatisfy { $0.url?.path() == "/api/quick-capture/record" })
        let bodies = try requests.map { request in
            let data = try #require(request.httpBody)
            return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        }
        #expect(Set(bodies.compactMap { $0["clientId"] as? String }).count == 1)
        let body = try #require(bodies.first)
        #expect(body["merchant"] as? String == "KORZINKA 24")
        #expect(body["note"] as? String == "кофе")
        #expect(body["categoryId"] as? String == CopyFixtures.food)
        #expect(body["accountId"] as? String == CopyFixtures.card)
        #expect(body["type"] as? String == "expense")
        #expect(body["text"] == nil)
        #expect(await harness.queue.state().captures.map(\.state) == [.sent])
    }

    @Test("карточка: «Повторить сегодня» закрывает её и пишет сохранённую запись, а не правки на карточке")
    func fromCard() async throws {
        let harness = try OfflineHarness(phrases: [Self.offline])
        try await harness.seeded([CopyFixtures.record("rec-1", seq: 0, description: "Хлеб")])
        let list = await list(harness)
        list.openCard(for: "rec-1")
        let card = try #require(list.card)
        #expect(card.canRepeat)
        card.setNote("Батон")

        await card.repeatToday()

        #expect(list.card == nil)
        let repeated = try #require(try await harness.copy.records().first)
        #expect(repeated.id.hasPrefix(CopyRecord.queuedPrefix))
        #expect(repeated.description == "Хлеб")
    }

    @Test("перевод «Повторить» не предлагает и ничего не пишет")
    func transferNotRepeated() async throws {
        var transfer = CopyFixtures.record("rec-1", seq: 0)
        transfer.semanticType = "own_transfer"
        let harness = try OfflineHarness(phrases: [Self.offline])
        try await harness.seeded([transfer])
        let list = await list(harness)

        #expect(!list.canRepeat("rec-1"))
        await list.repeatRecord("rec-1")

        #expect(await harness.queue.state().captures.isEmpty)
    }
}
