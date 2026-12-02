import Foundation
import Testing
@testable import Kapelka

/// The bar at the bottom of «Записи» (FT-221, review of PR #161; over the copy since #483): a new delete takes the bar
/// over, a «Вернуть» that failed says so with its own «Вернуть» even when another delete has the bar, and with
/// VoiceOver the bar stays until it is closed or another edit starts.
@MainActor
@Suite("Записи: плашка")
struct RecordsNoticeTests {
    private let timer = ManualTimer()

    private func seeded(voiceOver: Bool = false) async throws -> (OfflineHarness, RecordsList) {
        let harness = try OfflineHarness()
        try await harness.seeded([
            CopyFixtures.record("rec-1", seq: 0),
            CopyFixtures.record("rec-2", seq: 0, description: "такси"),
        ])
        let list = harness.makeList(wait: timer.onMain, keepsNotices: { voiceOver })
        await list.reload()
        return (harness, list)
    }

    @Test("новое удаление забирает плашку: прежнее сообщение не остаётся рядом с новым «Вернуть»")
    func newDeleteTakesTheBarOver() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        await list.delete([RecordsNotice.Item(id: "gone", title: "хлеб")])
        #expect(list.notice?.message == "Запись уже удалена")

        await list.delete("rec-1")

        #expect(list.notice?.message == nil)
        #expect(list.notice?.text == "Удалено")
        #expect(list.notice?.restorable == ["rec-1"])
    }

    @Test("«Вернуть» не прошёл, когда плашку забрало другое удаление, — сообщение со своим «Вернуть»")
    func failedRestoreSaysSoOverAnotherDelete() {
        let bar = RecordsNoticeBar(wait: timer.onMain, keepsOpen: { false })
        let taxi = RecordsNotice.Item(id: "b", title: "такси")
        let coffee = RecordsNotice.Item(id: "c", title: "кофе")
        bar.offerUndo(RecordsNotice.Undo(items: [taxi]))
        #expect(bar.startRestoring(["b"]))
        bar.takeOver()
        bar.offerUndo(RecordsNotice.Undo(items: [coffee]))
        #expect(bar.notice?.restorable == ["c"])

        bar.restoreFailed([taxi], message: "Не вернул «такси» — нет связи")

        #expect(bar.notice?.message == "Не вернул «такси» — нет связи")
        #expect(bar.notice?.restorable == ["b"])
        #expect(bar.notice?.undo?.isRestoring == false)
    }

    @Test("с VoiceOver плашка не уходит по таймеру — пока её не закроют или не начнётся новое действие")
    func voiceOverKeepsTheBar() async throws {
        let (harness, list) = try await seeded(voiceOver: true)
        defer { withExtendedLifetime(harness) {} }
        await list.delete("rec-1")

        #expect(await eventually { timer.durations.count == 1 })
        timer.fire()
        #expect(await eventually { timer.returned == 1 })
        #expect(list.notice?.restorable == ["rec-1"])

        await list.delete("rec-2")
        #expect(list.notice?.restorable == ["rec-2"])

        list.dismissNotice()
        #expect(list.notice == nil)
    }
}
