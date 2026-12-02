import Foundation
import Testing
@testable import Kapelka

/// Edits of «Записи» through the queue (#483, `ios-offline-sync.md`, раздел 3): delete, «Вернуть», a category and «Да,
/// верно» show at once, without a network too; the queue sends them later; a refusal of the server takes the change
/// back by itself.
@MainActor
@Suite("Записи: правка без связи через очередь (#483)")
struct HistoryEditsTests {
    private static let offline = FakeTransport.Reply.failure(.notConnectedToInternet)

    private func seeded(
        edits: [FakeTransport.Reply] = [],
        records: [CopyRecord] = [CopyFixtures.record("rec-1", seq: 0), CopyFixtures.record("rec-2", seq: 0, description: "такси")],
        feedback: Events = Events(),
        timer: ManualTimer = ManualTimer()
    ) async throws -> (OfflineHarness, RecordsList) {
        let harness = try OfflineHarness(edits: edits)
        try await harness.seeded(records)
        let list = harness.makeList(wait: timer.onMain, feedback: { feedback.add($0) })
        await list.reload()
        return (harness, list)
    }

    // MARK: Delete

    @Test("свайп без связи: строка уходит сразу, удаление ждёт в очереди; «Вернуть» снимает его — запроса нет")
    func deleteAndUndoOffline() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }

        await list.delete("rec-1")

        #expect(list.titles == ["такси"])
        #expect(list.notice?.text == "Удалено")
        #expect(await harness.queue.state().operations.map(\.recordId) == ["rec-1"])

        await list.restoreDeleted()

        #expect(list.titles.sorted() == ["кофе", "такси"])
        #expect(list.notice == nil)
        #expect(await harness.queue.state().operations.isEmpty)
        await harness.queue.flush()
        #expect(await harness.edits.requests.isEmpty)
    }

    @Test("удаление ушло на сервер — «Вернуть» шлёт restore; запись снова в истории")
    func undoAfterSent() async throws {
        let (harness, list) = try await seeded(edits: [
            OperationReply.deleted,
            OperationReply.record(CopyFixtures.record("rec-1", seq: 0)),
        ])
        defer { withExtendedLifetime(harness) {} }
        await list.delete("rec-1")
        await harness.queue.flush()
        await list.reload()
        #expect(list.titles == ["такси"])

        await list.restoreDeleted()
        #expect(list.titles.sorted() == ["кофе", "такси"])
        await harness.queue.flush()

        #expect(await harness.sentRoutes() == ["DELETE /api/transactions/rec-1", "POST /api/transactions/rec-1/restore"])
        #expect(try await harness.store.record("rec-1")?.isDeleted == false)
    }

    @Test("второе удаление при видимой плашке — «Вернуть» относится к нему, первое остаётся удалённым")
    func secondDeleteTakesTheBar() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }

        await list.delete("rec-1")
        await list.delete("rec-2")
        await list.restoreDeleted()

        #expect(list.titles == ["такси"])
        #expect(await harness.queue.state().operations.map(\.recordId) == ["rec-1"])
    }

    @Test("плашка уходит через 5 с; удалённая — ушла и из истории")
    func barGoesAfterFiveSeconds() async throws {
        let timer = ManualTimer()
        let (harness, list) = try await seeded(timer: timer)
        defer { withExtendedLifetime(harness) {} }

        await list.delete("rec-1")
        #expect(await eventually { timer.durations == [.seconds(5)] })
        timer.fire()

        #expect(await eventually { @MainActor in list.notice == nil })
        #expect(list.titles == ["такси"])
    }

    @Test("«Удалить» на карточке фразы — каждая запись, плашка «Удалено 2 · Вернуть»; «Вернуть» возвращает обе")
    func deletePhraseRecords() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        var changes: [RecordsChange] = []
        list.changed = { changes.append($0) }
        let items = [RecordsNotice.Item(id: "rec-1", title: "кофе"), RecordsNotice.Item(id: "rec-2", title: "такси")]

        await list.delete(items)
        #expect(list.titles.isEmpty)
        #expect(list.notice?.text == "Удалено 2")
        #expect(await harness.queue.state().operations.count == 2)

        await list.restoreDeleted()
        #expect(list.titles.count == 2)
        #expect(changes == [.deleted(["rec-1", "rec-2"]), .restored(["rec-1", "rec-2"])])
    }

    @Test("записи нет в копии — «Запись уже удалена», для карточки это тоже удаление")
    func deleteMissing() async throws {
        let feedback = Events()
        let (harness, list) = try await seeded(feedback: feedback)
        defer { withExtendedLifetime(harness) {} }
        var changes: [RecordsChange] = []
        list.changed = { changes.append($0) }

        await list.delete([RecordsNotice.Item(id: "gone", title: "хлеб")])

        #expect(list.notice?.text == "Запись уже удалена")
        #expect(changes == [.deleted(["gone"])])
        #expect(feedback.events == [.editFailed])
    }

    // MARK: Category and «Да, верно»

    @Test("смена категории без связи — строка сразу с новой категорией, «успех», правка ждёт в очереди с expected")
    func categoryOffline() async throws {
        let feedback = Events()
        let (harness, list) = try await seeded(edits: [Self.offline], feedback: feedback)
        defer { withExtendedLifetime(harness) {} }

        try await list.setCategory(CopyFixtures.cafe, of: "rec-1")

        #expect(list.record(id: "rec-1")?.category == "Кафе")
        #expect(list.days.flatMap(\.rows).first { $0.id == "rec-1" }?.details == "Кафе · Карта")
        #expect(feedback.events == [.editSaved])
        await harness.queue.flush()
        let body = try #require(try await harness.sentBodies().first)
        #expect(body["categoryId"] as? String == CopyFixtures.cafe)
        #expect((body["expected"] as? [String: Any])?["categoryId"] as? String == CopyFixtures.food)
        #expect(await harness.queue.state().operations.count == 1)
    }

    @Test("сервер отказал (404) — правка откатывается сама: в истории категория сервера")
    func refusalRollsBack() async throws {
        let (harness, list) = try await seeded(edits: [OperationReply.gone])
        defer { withExtendedLifetime(harness) {} }

        try await list.setCategory(CopyFixtures.cafe, of: "rec-1")
        #expect(list.record(id: "rec-1")?.category == "Кафе")
        await harness.queue.flush()
        await list.queueChanged()

        #expect(list.record(id: "rec-1")?.category == "Продукты")
    }

    @Test("«Да, верно» без связи — «!» снят сразу; PUT { needsReview: false } уходит потом")
    func confirmOffline() async throws {
        let (harness, list) = try await seeded(
            edits: [OperationReply.record(CopyFixtures.record("rec-1", seq: 0, needsReview: false))],
            records: [CopyFixtures.record("rec-1", seq: 0, needsReview: true)]
        )
        defer { withExtendedLifetime(harness) {} }
        #expect(list.days.first?.rows.first?.needsReview == true)

        try await list.confirm("rec-1")
        #expect(list.days.first?.rows.first?.needsReview == false)

        await harness.queue.flush()
        let body = try #require(try await harness.sentBodies().first)
        #expect(body["needsReview"] as? Bool == false)
        let expected = try #require(body["expected"] as? [String: Any])
        #expect(Set(expected.keys) == ["categoryId", "needsReview", "type"])
    }

    // MARK: The sheet

    @Test("шторка: видимые категории типа записи из копии; выбор сохраняет и закрывает; та же — без правки")
    func picker() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        list.openPicker(for: "rec-1")
        let picker = try #require(list.picker)

        await picker.load()
        guard case let .loaded(choices) = picker.choices else {
            Issue.record("not loaded")
            return
        }
        #expect(choices.visible.map(\.name) == ["Кафе", "Продукты"])
        #expect(await picker.choose(CopyFixtures.food))
        #expect(list.picker == nil)
        #expect(await harness.queue.state().operations.isEmpty)

        list.openPicker(for: "rec-1")
        #expect(await list.picker?.choose(CopyFixtures.cafe) == true)
        #expect(list.picker == nil)
        #expect(list.record(id: "rec-1")?.categoryId == CopyFixtures.cafe)
    }

    @Test("скрытая текущая категория — отдельной строкой с галочкой; другие скрытые и чужого типа — нет")
    func hiddenCurrentApart() async throws {
        let harness = try OfflineHarness()
        defer { withExtendedLifetime(harness) {} }
        await harness.server.putCategory("cat-gifts", name: "Подарки", isHidden: true)
        await harness.server.putCategory("cat-pets", name: "Питомцы", isHidden: true)
        try await harness.seeded([CopyFixtures.record("rec-1", seq: 0, categoryId: "cat-gifts")])
        let list = harness.makeList()
        await list.reload()
        list.openPicker(for: "rec-1")
        let picker = try #require(list.picker)

        await picker.load()

        guard case let .loaded(choices) = picker.choices else {
            Issue.record("not loaded")
            return
        }
        #expect(picker.currentId == "cat-gifts")
        #expect(choices.hiddenCurrent?.id == "cat-gifts")
        #expect(choices.hiddenCurrent?.name == "Подарки")
        #expect(!choices.visible.map(\.id).contains("cat-gifts"))
        #expect(!choices.visible.map(\.id).contains("cat-pets"))
        #expect(!choices.visible.map(\.id).contains(CopyFixtures.salary))
    }

    @Test("ответ по шторке одной записи закрывает только её, а не открытую с тех пор шторку другой")
    func answerClosesItsOwnSheet() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        list.openPicker(for: "rec-1")
        let first = try #require(list.picker)
        list.openPicker(for: "rec-2")
        let second = try #require(list.picker)

        #expect(await first.choose(CopyFixtures.cafe))

        #expect(list.picker === second)
        #expect(list.record(id: "rec-1")?.categoryId == CopyFixtures.cafe)
        first.close()
        #expect(list.picker === second)
        second.close()
        #expect(list.picker == nil)
    }

    // MARK: No copy yet

    @Test("копии ещё нет — «Удалить» на карточке говорит это, а не «Сервер не ответил»")
    func deleteWithoutCopy() async throws {
        let feedback = Events()
        let harness = try OfflineHarness()
        defer { withExtendedLifetime(harness) {} }
        let list = harness.makeList(feedback: { feedback.add($0) })
        var changes: [RecordsChange] = []
        list.changed = { changes.append($0) }

        await list.delete([RecordsNotice.Item(id: "rec-1", title: "хлеб"), RecordsNotice.Item(id: "rec-2", title: "бензин")])

        #expect(list.notice?.message == "Записи ещё не загрузились на телефон — откройте вкладку «Записи» и попробуйте ещё раз")
        #expect(list.notice?.undo == nil)
        #expect(changes.isEmpty)
        #expect(feedback.events == [.editFailed])
        #expect(await harness.queue.state().operations.isEmpty)
    }

    @Test("копии нет, потому что сервер старый (без /api/sync), — «Удалить» называет причину синхронизации")
    func deleteWithoutCopyOldServer() async throws {
        let harness = try OfflineHarness()
        defer { withExtendedLifetime(harness) {} }
        await harness.server.interrupt([.http(404, body: RecordsReply.routeNotFound)])
        let list = harness.makeList()
        await list.refresh()
        #expect(list.screen == .failed(.refused))

        await list.delete([RecordsNotice.Item(id: "rec-1", title: "хлеб")])

        #expect(list.notice?.message == "Сервер не принял запрос")
    }

    @Test("«!»: общая фраза; «Да, верно» в шторке снимает его")
    func reviewInSheet() async throws {
        let (harness, list) = try await seeded(records: [CopyFixtures.record("rec-1", seq: 0, needsReview: true)])
        defer { withExtendedLifetime(harness) {} }
        list.openPicker(for: "rec-1")
        let picker = try #require(list.picker)
        #expect(picker.needsReview)

        await picker.load()
        #expect(picker.review == RecordReview(assumed: []))
        #expect(await picker.confirm())
        #expect(list.record(id: "rec-1")?.needsReview == false)
    }

    @Test("«Вернуть» сработало — «успех»; удаление — без отклика")
    func feedbackOfUndo() async throws {
        let feedback = Events()
        let (harness, list) = try await seeded(feedback: feedback)
        defer { withExtendedLifetime(harness) {} }

        await list.delete("rec-1")
        #expect(feedback.events.isEmpty)
        await list.restoreDeleted()
        #expect(feedback.events == [.editSaved])
    }
}

/// The haptic events in order.
@MainActor
final class Events {
    private(set) var events: [FeedbackEvent] = []

    func add(_ event: FeedbackEvent) {
        events.append(event)
    }
}
