import Foundation
import Testing
@testable import Kapelka

/// The card open while a synchronisation changes its record (#664): «Готово» sends `expected` as the card saw the
/// record, so a field changed in both places is a conflict by the common scheme, not a silent overwrite.
@MainActor
@Suite("Карточка записи: правка поверх синка (#664)")
struct RecordCardSyncTests {
    private func opened(edits: [FakeTransport.Reply] = []) async throws -> (OfflineHarness, RecordsList, RecordCard) {
        let harness = try OfflineHarness(edits: edits)
        try await harness.seeded()
        let list = harness.makeList()
        await list.reload()
        list.openCard(for: "rec-1")
        return (harness, list, try #require(list.card))
    }

    /// The Mini App changes «rec-1» and the copy comes up to the server while the card is open.
    private func changedElsewhere(_ harness: OfflineHarness, _ list: RecordsList, _ record: CopyRecord) async throws {
        await harness.server.put(record)
        #expect(await harness.sync.sync(.pull) == .synced)
        await list.reload()
    }

    private func onlyEdit(_ harness: OfflineHarness) async throws -> CopyEdit {
        let operations = await harness.queue.state().operations
        #expect(operations.count == 1)
        guard case let .edit(edit)? = operations.first?.action else {
            throw NotAnEdit()
        }
        return edit
    }

    private struct NotAnEdit: Error {}

    @Test("сумму поменяли в Mini App, пока карточка открыта: expected — сумма, которую видела карточка")
    func expectedAsSeen() async throws {
        let (harness, list, card) = try await opened()
        defer { withExtendedLifetime(harness) {} }
        try await changedElsewhere(harness, list, CopyFixtures.record("rec-1", seq: 0, amountMinor: 2_700_000))
        #expect(list.record(id: "rec-1")?.amountMinor == 2_700_000)

        card.setAmount(3_000_000)
        await card.save()

        let edit = try await onlyEdit(harness)
        #expect(edit.changes[.amountMinor] == .int(3_000_000))
        #expect(edit.expected[.amountMinor] == .int(2_500_000))
    }

    @Test("сервер отвечает конфликтом — сумма Mini App остаётся, над списком заметка")
    func conflictNote() async throws {
        let kept = CopyFixtures.record("rec-1", seq: 0, amountMinor: 2_700_000)
        let (harness, list, card) = try await opened(edits: [
            OperationReply.record(kept, conflicts: #"[{"field":"amountMinor","value":2700000}]"#),
        ])
        defer { withExtendedLifetime(harness) {} }
        try await changedElsewhere(harness, list, kept)

        card.setAmount(3_000_000)
        await card.save()
        await harness.queue.flush()
        await list.reload()

        let body = try #require(try await harness.sentBodies().first)
        let expected = try #require(body["expected"] as? [String: Any])
        #expect(expected["amountMinor"] as? Int == 2_500_000)
        #expect(list.record(id: "rec-1")?.amountMinor == 2_700_000)
        #expect(list.notes.count == 1)
    }

    @Test("в Mini App поменяли другое поле — оно не уходит и не перезаписывается, expected своей группы — как сейчас")
    func otherGroupUntouched() async throws {
        let (harness, list, card) = try await opened()
        defer { withExtendedLifetime(harness) {} }
        try await changedElsewhere(harness, list, CopyFixtures.record("rec-1", seq: 0, description: "латте"))

        card.setAmount(3_000_000)
        await card.save()

        let edit = try await onlyEdit(harness)
        #expect(Set(edit.changes.keys) == [.amountMinor])
        #expect(edit.expected[.description] == nil)
        #expect(edit.expected[.amountMinor] == .int(2_500_000))
        #expect(list.record(id: "rec-1")?.description == "латте")
    }

    @Test("в карточке выбрали то же, что пришло из Mini App — правки нет, конфликта нет")
    func sameAsElsewhere() async throws {
        let (harness, list, card) = try await opened()
        defer { withExtendedLifetime(harness) {} }
        try await changedElsewhere(harness, list, CopyFixtures.record("rec-1", seq: 0, amountMinor: 3_000_000))

        card.setAmount(3_000_000)
        await card.save()

        #expect(list.card == nil)
        #expect(await harness.queue.state().operations.isEmpty)
    }
}
