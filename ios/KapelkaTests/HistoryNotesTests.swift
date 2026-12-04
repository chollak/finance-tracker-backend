import Foundation
import Testing
@testable import Kapelka

/// Notes over «Записи» about operations the server did not do as asked (#483, `ios-offline-sync.md`, раздел 4): a
/// conflict with the Mini App — the text of the board, the way to the record, the edit again in one tap — and the
/// refusals (`400`, `404`, `403 AUTHORIZATION_ERROR` with the server's real bodies).
@MainActor
@Suite("Записи: заметки о конфликтах и отказах (#483)")
struct HistoryNotesTests {
    private static let offline = FakeTransport.Reply.failure(.notConnectedToInternet)

    /// `PUT` with `expected` when the category was changed in the Mini App after the phone saw it: the record as the
    /// server keeps it, and the group it kept.
    private static let conflict = OperationReply.record(
        CopyFixtures.record("rec-1", seq: 0, categoryId: "cat-other"),
        conflicts: #"[{"field":"categoryId","value":"cat-other"},{"field":"needsReview","value":false}]"#
    )

    nonisolated private static let refused400: FakeTransport.Reply = .http(
        400,
        body: #"{"success":false,"error":{"code":"VALIDATION_ERROR","message":"expected is required for a group","timestamp":"2026-12-02T10:00:00.000Z"}}"#
    )

    private func seeded(edits: [FakeTransport.Reply]) async throws -> (OfflineHarness, RecordsList) {
        let harness = try OfflineHarness(edits: edits)
        await harness.server.putCategory("cat-other", name: "Подарки")
        try await harness.seeded([
            CopyFixtures.record("rec-1", seq: 0),
            CopyFixtures.record("rec-2", seq: 0, description: "такси"),
        ])
        let list = harness.makeList()
        await list.rootViewChanged(onScreen: true)
        return (harness, list)
    }

    @Test("конфликт: «Категорию изменили в Mini App — оставил «Подарки»», в строке — значение сервера")
    func conflictNote() async throws {
        let (harness, list) = try await seeded(edits: [Self.conflict])
        defer { withExtendedLifetime(harness) {} }

        try await list.update("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
        await harness.queue.flush()
        await list.queueChanged()

        let note = try #require(list.notes.first)
        #expect(list.notes.count == 1)
        #expect(note.text == "Категорию изменили в Mini App — оставил «Подарки»")
        #expect(note.subject == "кофе · −25\u{00A0}000\u{00A0}сум")
        #expect(note.retry == "Поставить «Кафе»")
        #expect(note.canShow)
        #expect(list.record(id: "rec-1")?.category == "Подарки")
    }

    @Test("«Показать» — к записи; «Поставить «Кафе»» — правка снова в одно касание, с expected того, что сейчас")
    func showAndRetry() async throws {
        let (harness, list) = try await seeded(edits: [Self.conflict, Self.offline])
        defer { withExtendedLifetime(harness) {} }
        try await list.update("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
        await harness.queue.flush()
        await list.queueChanged()
        let note = try #require(list.notes.first)

        list.showNote(note.id)
        #expect(list.scroll?.target == .record("rec-1"))
        #expect(list.highlighted == "rec-1")

        await list.retryNote(note.id)

        #expect(list.notes.isEmpty)
        #expect(list.record(id: "rec-1")?.category == "Кафе")
        await harness.queue.flush()
        let bodies = try await harness.sentBodies()
        #expect(bodies.count == 2)
        #expect(bodies[1]["categoryId"] as? String == CopyFixtures.cafe)
        #expect((bodies[1]["expected"] as? [String: Any])?["categoryId"] as? String == "cat-other")
    }

    @Test("«Закрыть» убирает заметку; после перезапуска её нет")
    func dismiss() async throws {
        let (harness, list) = try await seeded(edits: [Self.conflict])
        defer { withExtendedLifetime(harness) {} }
        try await list.update("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
        await harness.queue.flush()
        await list.queueChanged()

        await list.dismissNote(try #require(list.notes.first).id)

        #expect(list.notes.isEmpty)
        #expect(await harness.queue.state().notes.isEmpty)
    }

    @Test(
        "отказ правки — «Правка не сохранилась: …», без повтора; правка откатилась",
        arguments: [
            (OperationReply.gone, "Правка не сохранилась: запись уже удалена"),
            (OperationReply.otherAccountsRecord, "Правка не сохранилась: сервер не принял запрос"),
            (refused400, "Правка не сохранилась: сервер не принял запрос"),
        ]
    )
    func rejectedEdit(reply: FakeTransport.Reply, text: String) async throws {
        let (harness, list) = try await seeded(edits: [reply])
        defer { withExtendedLifetime(harness) {} }

        try await list.update("rec-1", [.categoryId: .string(CopyFixtures.cafe)])
        await harness.queue.flush()
        await list.queueChanged()

        let note = try #require(list.notes.first)
        #expect(note.text == text)
        #expect(note.retry == nil)
        #expect(list.record(id: "rec-1")?.category == "Продукты")
    }

    @Test("отказ удаления (403 AUTHORIZATION_ERROR) — «Не удалил «кофе»: сервер не принял запрос», запись снова в истории")
    func rejectedDelete() async throws {
        let (harness, list) = try await seeded(edits: [OperationReply.otherAccountsRecord])
        defer { withExtendedLifetime(harness) {} }

        await list.delete("rec-1")
        #expect(list.titles == ["такси"])
        await harness.queue.flush()
        await list.queueChanged()

        #expect(list.notes.map(\.text) == ["Не удалил «кофе»: сервер не принял запрос"])
        #expect(list.notes.first?.canShow == true)
        #expect(list.titles.sorted() == ["кофе", "такси"])
    }

    @Test("тексты: конфликт без имени категории и не по категории; отказ без записи")
    func texts() {
        let categories = ["cat-food": CopyFixtures.category(CopyFixtures.food, seq: 1, name: "Продукты")]
        #expect(RecordsNotes.conflictText([EditConflict(field: "categoryId", value: .string("gone"))], categories: categories)
            == "Категорию изменили в Mini App — оставил как там")
        #expect(RecordsNotes.conflictText([EditConflict(field: "type", value: .string("income"))], categories: categories)
            == "Запись изменили в Mini App — оставил как там")
        #expect(RecordsNotes.rejectedText(.restore, reason: "запись уже удалена", title: nil)
            == "Не вернул запись: запись уже удалена")
    }

    @Test("заметка из сборки до #483 — без действия: читается, текст общий, повтора нет")
    func noteWithoutAction() throws {
        let json = #"{"id":"3903229C-4ACB-4547-8620-13DC3B9FAA9E","recordId":"rec-1","kind":{"rejected":{"_0":"запись уже удалена"}},"at":815000000}"#
        let note = try JSONDecoder().decode(OperationNote.self, from: Data(json.utf8))
        #expect(note.action == nil)
        let history = CopyHistory(notes: [note])
        #expect(RecordsNotes.cards(history).first?.text == "Правка не сохранилась: запись уже удалена")
        #expect(RecordsNotes.cards(history).first?.canShow == false)
    }
}
