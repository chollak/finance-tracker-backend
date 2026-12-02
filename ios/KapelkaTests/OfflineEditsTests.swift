import Foundation
import Testing
@testable import Kapelka

/// Edits, deletions and «Вернуть» over the copy, in the queue next to the phrases (#481, `ios-offline-sync.md`,
/// разделы 3–4).
@Suite("Правки без связи: очередь операций (#481)")
struct OfflineEditsTests {
    private static let offline = FakeTransport.Reply.failure(.notConnectedToInternet)

    @Test("правка видна сразу, до отправки; копия не меняется, пока сервер не ответил")
    func shownAtOnce() async throws {
        let harness = try OfflineHarness(edits: [Self.offline])
        try await harness.seeded()

        try await harness.copy.edit("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
        await harness.queue.flush()

        #expect(try await harness.copy.record("rec-1")?.categoryId == CopyFixtures.cafe)
        #expect(try await harness.store.record("rec-1")?.categoryId == CopyFixtures.food)
        #expect(await harness.queue.state().operations.count == 1)
        #expect(await harness.queue.state().wait == .offline)
    }

    @Test("категория: в expected вся группа и тип записи; в теле только изменённое")
    func categoryExpected() async throws {
        let harness = try OfflineHarness(edits: [OperationReply.record(CopyFixtures.record("rec-1", seq: 0, categoryId: CopyFixtures.cafe))])
        try await harness.seeded()

        try await harness.copy.edit("rec-1", [.categoryId: .string(CopyFixtures.cafe), .description: .string("кофе")])
        await harness.queue.flush()

        let body = try #require(try await harness.sentBodies().first)
        #expect(await harness.sentRoutes() == ["PUT /api/transactions/rec-1"])
        #expect(body["categoryId"] as? String == CopyFixtures.cafe)
        #expect(body["description"] == nil)
        let expected = try #require(body["expected"] as? [String: Any])
        #expect(expected.keys.sorted() == ["categoryId", "needsReview", "type"])
        #expect(expected["categoryId"] as? String == CopyFixtures.food)
        #expect(expected["needsReview"] as? Bool == false)
        #expect(expected["type"] as? String == "expense")
        let cookie = await harness.edits.requests.first?.value(forHTTPHeaderField: "Cookie")
        #expect(cookie == "daftar_session=\(TestSettings.session)")
    }

    @Test("новый type несёт в expected ещё categoryId и needsReview")
    func typeCarriesCategory() async throws {
        let harness = try OfflineHarness(edits: [Self.offline])
        try await harness.seeded()

        try await harness.copy.edit("rec-1", [.type: .string("income"), .semanticType: .string("income")])
        await harness.queue.flush()

        let body = try #require(try await harness.sentBodies().first)
        let expected = try #require(body["expected"] as? [String: Any])
        #expect(expected.keys.sorted() == ["categoryId", "needsReview", "semanticType", "type"])
        #expect(expected["categoryId"] as? String == CopyFixtures.food)
        #expect(Set((body.keys)) == ["type", "semanticType", "expected"])
    }

    @Test("сумма: в expected вся группа «деньги» — сумма, валюта, счёт")
    func moneyExpected() async throws {
        let harness = try OfflineHarness(edits: [Self.offline])
        try await harness.seeded()

        try await harness.copy.edit("rec-1", [.amountMinor: .int(3_000_000)])
        await harness.queue.flush()

        let expected = try #require(try await harness.sentBodies().first?["expected"] as? [String: Any])
        #expect(expected.keys.sorted() == ["accountId", "amountMinor", "currency"])
        #expect(expected["amountMinor"] as? Int == 2_500_000)
    }

    @Test("две правки подряд — одна операция: expected первой, значения последней")
    func twoEditsMerge() async throws {
        let harness = try OfflineHarness(edits: [Self.offline])
        try await harness.seeded()

        try await harness.copy.edit("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
        try await harness.copy.edit("rec-1", [.categoryId: .string("cat-other"), .description: .string("латте")])
        let operations = await harness.queue.state().operations
        #expect(operations.count == 1)
        guard case let .edit(edit) = try #require(operations.first).action else {
            Issue.record("not an edit")
            return
        }
        #expect(edit.changes == [.categoryId: .string("cat-other"), .description: .string("латте")])
        #expect(edit.expected == [
            .categoryId: .string(CopyFixtures.food), .needsReview: .bool(false), .type: .string("expense"),
            .description: .string("кофе"),
        ])
    }

    @Test("A→B→A — операция снимается, запроса нет")
    func backAndForth() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()

        try await harness.copy.edit("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
        try await harness.copy.edit("rec-1", [.categoryId: .string(CopyFixtures.food)])
        #expect(await harness.queue.state().operations.isEmpty)
        await harness.queue.flush()
        #expect(await harness.edits.requests.isEmpty)
    }

    @Test("удаление и «Вернуть» подряд снимают друг друга")
    func deleteAndRestore() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()

        try await harness.copy.delete("rec-1")
        #expect(try await harness.copy.record("rec-1")?.isDeleted == true)
        try await harness.copy.restore("rec-1")
        #expect(await harness.queue.state().operations.isEmpty)
        #expect(try await harness.copy.record("rec-1")?.isDeleted == false)
        await harness.queue.flush()
        #expect(await harness.edits.requests.isEmpty)
    }

    @Test("без копии правки без связи нет")
    func noCopyNoEdit() async throws {
        let harness = try OfflineHarness()
        await #expect(throws: CopyEditFailure.noCopy) {
            try await harness.copy.edit("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
        }
        await #expect(throws: CopyEditFailure.noCopy) { try await harness.copy.delete("rec-1") }
        #expect(await harness.queue.state().operations.isEmpty)
    }

    @Test("запись, которой нет в копии, не правится")
    func notInCopy() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        await #expect(throws: CopyEditFailure.notInCopy) { try await harness.copy.delete("rec-404") }
    }

    @Test("правка за удалением той же записи ждёт его: уходят по порядку")
    func orderPerRecord() async throws {
        let harness = try OfflineHarness(edits: [OperationReply.deleted, OperationReply.gone])
        try await harness.seeded()

        try await harness.copy.delete("rec-1")
        harness.queues.clock.advance(by: 1)
        // Shown deleted, edited still: the edit waits behind the deletion
        try await harness.queue.addOperation(RecordOperation(
            id: UUID(), recordId: "rec-1", owner: CopyFixtures.owner,
            action: .edit(CopyEdit(changes: [.description: .string("латте")], expected: [.description: .string("кофе")])),
            queuedAt: harness.queues.clock.now
        ))
        await harness.queue.flush()

        #expect(await harness.sentRoutes() == ["DELETE /api/transactions/rec-1", "PUT /api/transactions/rec-1"])
        #expect(await harness.queue.state().operations.isEmpty)
        #expect(await harness.queue.state().notes.map(\.kind) == [.rejected("запись уже удалена")])
        #expect(try await harness.store.record("rec-1")?.isDeleted == true)
    }

    @Test(
        "401 и 403 ACCESS_NOT_ALLOWED — операции сессии ждут входа, фраза за ними уходит",
        arguments: [OperationReply.sessionEnded, OperationReply.accessNotAllowed]
    )
    func sessionWaits(reply: FakeTransport.Reply) async throws {
        let harness = try OfflineHarness(edits: [reply])
        try await harness.seeded()
        try await harness.copy.edit("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
        harness.queues.clock.advance(by: 1)
        let phrase = try await harness.queue.add("такси 18к")
        harness.queues.clock.advance(by: 1)
        try await harness.copy.delete("rec-1")

        await harness.queue.flush()

        let state = await harness.queue.state()
        #expect(await harness.edits.requests.count == 1)
        #expect(state.captures.first { $0.clientId == phrase.clientId }?.state == .sent)
        #expect(state.operations.count == 2)
        #expect(!state.tokenRefused)
        #expect(harness.ended.value == [TestSettings.session])
        #expect(try await harness.store.record("rec-1") != nil)
    }

    @Test("403 AUTHORIZATION_ERROR (чужая запись) — отклонена, заметка, следующая операция уходит")
    func otherAccountsRecord() async throws {
        let harness = try OfflineHarness(
            edits: [OperationReply.otherAccountsRecord, OperationReply.record(CopyFixtures.record("rec-2", seq: 0, description: "чай"))]
        )
        try await harness.seeded([CopyFixtures.record("rec-1", seq: 0), CopyFixtures.record("rec-2", seq: 0)])
        try await harness.copy.edit("rec-1", [.description: .string("латте")])
        harness.queues.clock.advance(by: 1)
        try await harness.copy.edit("rec-2", [.description: .string("чай")])

        await harness.queue.flush()

        let state = await harness.queue.state()
        #expect(await harness.edits.requests.count == 2)
        #expect(state.operations.isEmpty)
        #expect(state.notes.map(\.recordId) == ["rec-1"])
        #expect(state.notes.first?.kind == .rejected("сервер не принял запрос"))
        #expect(harness.ended.value.isEmpty)
        #expect(try await harness.copy.record("rec-1")?.description == "кофе")
        #expect(try await harness.copy.record("rec-2")?.description == "чай")
    }

    @Test("401 фразы — токен: стоит вся очередь, операции тоже")
    func tokenStopsAll() async throws {
        let harness = try OfflineHarness(phrases: [.http(401, body: ServerReply.invalidToken)])
        try await harness.seeded()
        _ = try await harness.queue.add("такси 18к")
        harness.queues.clock.advance(by: 1)
        try await harness.copy.edit("rec-1", [.categoryId: .string(CopyFixtures.cafe)])

        await harness.queue.flush()

        #expect(await harness.queue.state().tokenRefused)
        #expect(await harness.queue.state().operations.count == 1)
        #expect(await harness.edits.requests.isEmpty)
    }

    @Test("конфликт — заметка с полями сервера, в копии значение сервера")
    func conflict() async throws {
        let kept = CopyFixtures.record("rec-1", seq: 0, categoryId: "cat-products-miniapp")
        let conflicts = #"[{"field":"categoryId","value":"cat-products-miniapp"},{"field":"needsReview","value":false}]"#
        let harness = try OfflineHarness(edits: [OperationReply.record(kept, conflicts: conflicts)])
        try await harness.seeded()

        try await harness.copy.edit("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
        await harness.queue.flush()

        let note = try #require(await harness.queue.state().notes.first)
        #expect(note.kind == .conflict([
            EditConflict(field: "categoryId", value: .string("cat-products-miniapp")),
            EditConflict(field: "needsReview", value: .bool(false)),
        ]))
        #expect(try await harness.copy.record("rec-1")?.categoryId == "cat-products-miniapp")
    }

    @Test("операция над копией другого telegramId не уходит никогда")
    func otherOwnerNeverSent() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        try await harness.copy.edit("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
        harness.settings.signIn(SignInReply.newerSessionSecret, account: CopyFixtures.otherOwner)

        await harness.queue.flush()

        #expect(await harness.edits.requests.isEmpty)
        #expect(await harness.queue.state().operations.isEmpty)
    }

    @Test("после 30 отправленных операций — одна синхронизация")
    func oneSyncAfterQueue() async throws {
        let records = (1...30).map { CopyFixtures.record("rec-\($0)", seq: 0) }
        let harness = try OfflineHarness(edits: records.map { OperationReply.record($0) })
        try await harness.seeded(records)
        for record in records {
            try await harness.queue.addOperation(RecordOperation(
                id: UUID(), recordId: record.id, owner: CopyFixtures.owner, action: .delete,
                queuedAt: harness.queues.clock.now
            ))
        }
        let syncsBefore = await harness.server.requests.count
        harness.queues.clock.advance(by: CopySync.minimumInterval)

        await harness.queue.flush()

        #expect(await harness.edits.requests.count == 30)
        #expect(await harness.server.requests.count == syncsBefore + 1)
    }

    @Test("404 на удаление — сделано: в копии удалена, заметки нет")
    func deleteGoneIsDone() async throws {
        let harness = try OfflineHarness(edits: [OperationReply.gone])
        try await harness.seeded()

        try await harness.copy.delete("rec-1")
        await harness.queue.flush()

        let state = await harness.queue.state()
        #expect(await harness.sentRoutes() == ["DELETE /api/transactions/rec-1"])
        #expect(state.operations.isEmpty)
        #expect(state.notes.isEmpty)
        #expect(try await harness.store.record("rec-1")?.isDeleted == true)
    }

    @Test("404 на правку — отклонена с заметкой «запись уже удалена», в копии прежнее значение")
    func editGoneIsRejected() async throws {
        let harness = try OfflineHarness(edits: [OperationReply.gone])
        try await harness.seeded()

        try await harness.copy.edit("rec-1", [.description: .string("латте")])
        await harness.queue.flush()

        let state = await harness.queue.state()
        #expect(state.operations.isEmpty)
        #expect(state.notes.map(\.kind) == [.rejected("запись уже удалена")])
        #expect(try await harness.copy.record("rec-1")?.description == "кофе")
    }

    @Test("таймаут — операция остаётся с попыткой; следующий проход шлёт тот же запрос")
    func retriedAfterTimeout() async throws {
        let answer = OperationReply.record(CopyFixtures.record("rec-1", seq: 0, description: "латте"))
        let harness = try OfflineHarness(edits: [.failure(.timedOut), answer])
        try await harness.seeded()
        try await harness.copy.edit("rec-1", [.description: .string("латте")])

        await harness.queue.flush()
        let waiting = await harness.queue.state()
        #expect(waiting.operations.map(\.attempts) == [1])
        #expect(waiting.wait == .noAnswer)

        await harness.queue.flush()

        let requests = await harness.edits.requests
        #expect(requests.count == 2)
        #expect(requests.map(\.url) == [requests[0].url, requests[0].url])
        #expect(requests.map(\.httpMethod) == ["PUT", "PUT"])
        let bodies = try await harness.sentBodies().map { NSDictionary(dictionary: $0) }
        #expect(bodies.count == 2)
        #expect(bodies[0] == bodies[1])
        #expect(await harness.queue.state().operations.isEmpty)
        #expect(try await harness.store.record("rec-1")?.description == "латте")
    }

    @Test("записи фразы ложатся в копию сразу")
    func phraseRecordsInCopy() async throws {
        let body = """
            {"success":true,"data":{"status":"saved","transactions":[{"id":"rec-taxi","amountMinor":1800000,\
            "type":"expense","semanticType":"expense","category":"Транспорт","categoryId":"cat-food",\
            "accountId":"acc-card","description":"такси","date":"2026-12-02","needsReview":false}],\
            "ack":{"title":"Записал","summary":"Такси · 18 000 сум"}}}
            """
        let harness = try OfflineHarness(phrases: [.http(200, body: body)])
        try await harness.seeded()
        let phrase = try await harness.queue.add("такси 18к")

        await harness.queue.flush()

        let record = try #require(try await harness.store.record("rec-taxi"))
        #expect(record.amountMinor == 1_800_000)
        #expect(record.date == "2026-12-02")
        #expect(record.clientId == phrase.clientId.uuidString.lowercased())
        #expect(record.source == "ios_shortcut")
    }
}
