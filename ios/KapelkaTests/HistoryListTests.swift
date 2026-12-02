import Foundation
import Testing
@testable import Kapelka

/// «Записи» over the copy on the phone (#483, `ios-offline-sync.md`, разделы 3–4): the whole history without a network,
/// the line over it, the screens without a copy, the session, the way to a record.
@MainActor
@Suite("Записи: история из копии на телефоне (#483)")
struct HistoryListTests {
    private static let offline = FakeTransport.Reply.failure(.notConnectedToInternet)

    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tashkent")!
        return calendar
    }

    /// 120 records over 40 days: more than two pages of the server's history (50).
    private static let longHistory: [CopyRecord] = (0..<120).map { index in
        let day = String(format: "2026-10-%02d", 28 - index / 4 % 28)
        return CopyFixtures.record(
            "rec-\(index)", seq: 0, description: "запись \(index)", date: index < 112 ? day : "2026-09-01"
        )
    }

    @Test("без связи история листается целиком: все записи копии по дням, без страниц и запросов")
    func wholeHistoryOffline() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded(Self.longHistory)
        let list = harness.makeList(calendar: calendar)
        await harness.server.interrupt([Self.offline])

        await list.rootViewChanged(onScreen: true)

        #expect(list.screen == .list)
        #expect(list.days.flatMap(\.rows).count == 120)
        #expect(list.days.last?.id == "2026-09-01")
        // Each day has its total: no page follows
        #expect(list.days.allSatisfy { $0.total != nil })
        #expect(list.days.first?.rows.first?.details == "Продукты · Карта")
    }

    @Test("связи нет — подпись «Нет связи · обновлено в 14:32», список из копии на месте")
    func staleCaption() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        let list = harness.makeList(calendar: calendar)
        await harness.server.interrupt([Self.offline])

        await list.refresh(pulled: true)

        #expect(list.screen == .list)
        #expect(list.titles == ["кофе"])
        #expect(list.status == .stale(.later(.offline), updatedAt: harness.queues.clock.now))
        #expect(list.caption(at: harness.queues.clock.now) == "Нет связи · обновлено в 14:32")
    }

    @Test("открыл вкладку — «Обновляю…», потом «Обновлено только что»")
    func refreshingCaption() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        let list = harness.makeList(calendar: calendar)

        let run = list.startRefresh()
        #expect(list.status == .refreshing)
        await run.value

        #expect(list.caption(at: harness.queues.clock.now) == "Обновлено только что")
    }

    @Test("потянул вниз — сервер спрашивается, даже если синхронизация была только что; подпись без «Обновляю…»")
    func pullAsksTheServer() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        let list = harness.makeList(calendar: calendar)
        let before = await harness.server.requests.count
        await harness.server.put(CopyFixtures.record("rec-2", seq: 0, description: "такси", date: "2026-12-02"))

        let pull = Task { await list.refresh(pulled: true) }
        #expect(list.status != .refreshing)
        await pull.value

        #expect(await harness.server.requests.count == before + 1)
        #expect(list.titles == ["такси", "кофе"])
    }

    @Test("несколько обновлений, пока одно идёт, — склеиваются в один проход следом за ним")
    func refreshesDuringOneJoinIt() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        let list = harness.makeList(calendar: calendar)
        let before = await harness.server.requests.count
        let answer = Gate()
        await harness.server.interrupt([.held(answer, Self.offline)])

        let first = Task { await list.refresh(pulled: true) }
        #expect(await eventually { await harness.server.requests.count == before + 1 })
        await harness.server.put(CopyFixtures.record("rec-2", seq: 0, description: "такси", date: "2026-12-02"))
        let others = (0..<3).map { _ in Task { await list.refresh(pulled: true) } }
        // The three are queued on the main actor before the test: they join the run before its answer comes
        await Task.yield()
        answer.open()
        await first.value
        for other in others {
            await other.value
        }

        #expect(await harness.server.requests.count == before + 2)
        #expect(list.titles == ["такси", "кофе"])
        #expect(list.status != .refreshing)
    }

    @Test("удалённые и архивные записи в историю не попадают (#491)")
    func deletedAndArchivedLeftOut() async throws {
        let harness = try OfflineHarness()
        var archived = CopyFixtures.record("rec-archived", seq: 0, description: "архив")
        archived.isArchived = true
        try await harness.seeded([
            CopyFixtures.record("rec-1", seq: 0),
            CopyFixtures.record("rec-deleted", seq: 0, description: "удалена", deletedAt: "2026-12-01T10:00:00.000Z"),
            archived,
        ])
        let list = harness.makeList(calendar: calendar)

        await list.reload()

        #expect(list.titles == ["кофе"])
        await #expect(throws: CopyEditFailure.notEditable) { try await harness.copy.edit("rec-archived", [.description: .string("x")]) }
        await #expect(throws: CopyEditFailure.notEditable) { try await harness.copy.delete("rec-archived") }
        await #expect(throws: CopyEditFailure.notEditable) { try await harness.copy.edit("rec-deleted", [.description: .string("x")]) }
    }

    @Test("копии ещё нет: загрузка; сервер не ответил — экран называет причину; пусто — «Записей пока нет»")
    func screensWithoutCopy() async throws {
        let harness = try OfflineHarness()
        let list = harness.makeList(calendar: calendar)
        #expect(list.screen == .loading)

        await harness.server.interrupt([Self.offline])
        await list.refresh()
        #expect(list.screen == .failed(.later(.offline)))
        #expect(list.status == nil)

        await harness.server.putAccount()
        await list.refresh(pulled: true)
        #expect(list.screen == .empty)
    }

    @Test("нет адреса — экран с «Настройки»; нет сессии и копии — вход")
    func notConfiguredAndSignedOut() async throws {
        let harness = try OfflineHarness()
        let list = harness.makeList(calendar: calendar)
        harness.settings.signIn(nil, account: nil)
        await list.refresh()
        #expect(list.screen == .signedOut)

        harness.settings.set(nil)
        await list.refresh()
        #expect(list.screen == .notConfigured)
    }

    @Test("запись фразы ложится в копию — список показывает её после чтения копии")
    func phraseRecordsAppear() async throws {
        let harness = try OfflineHarness(phrases: [.http(200, body: CaptureReplyBodies.breadAndPetrol)])
        await harness.server.putAccount("3cacdec0-0136-11a2-62a2-12e4e96411cf")
        try await harness.seeded()
        let list = harness.makeList(calendar: calendar)
        await list.reload()

        _ = try await harness.queue.add("хлеб 5к и бензин 200к картой")
        await harness.queue.flush()
        await list.reload()

        #expect(list.titles == ["кофе", "хлеб", "бензин"])
    }

    @Test("сессия кончилась или вошёл другой — на экране ничего от прошлого входа (#467)")
    func forget() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded()
        let list = harness.makeList(calendar: calendar)
        await list.reload()
        list.query.text = "кофе"

        list.forget()

        #expect(list.days.isEmpty)
        #expect(list.query == RecordsQuery())
        #expect(list.screen == .loading)
    }

    @Test("переход к записи: прокрутка и подсветка; скрытая поиском — поиск снят; нет её — вкладка сверху")
    func reveal() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded([
            CopyFixtures.record("rec-1", seq: 0),
            CopyFixtures.record("rec-2", seq: 0, description: "такси"),
        ])
        let list = harness.makeList(calendar: calendar)
        await list.rootViewChanged(onScreen: true)

        list.reveal("rec-2")
        #expect(list.scroll?.target == .record("rec-2"))
        #expect(list.highlighted == "rec-2")

        list.query.text = "кофе"
        list.reveal("rec-2")
        #expect(list.query.isEmpty)
        #expect(list.scroll?.target == .record("rec-2"))

        list.reveal("missing")
        #expect(list.scroll?.target == .top)
        #expect(list.highlighted == nil)
        #expect(RecordsFocus.row(after: RecordsScroll(number: 1, target: .record("b"))) == "b")
        #expect(RecordsFocus.row(after: RecordsScroll(number: 1, target: .top)) == nil)
    }

    @Test("старый records.json стирается при запуске; без файла — тихо (#483)")
    func legacyCacheRemoved() throws {
        let folder = try TestFolders.make()
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appending(path: "records.json")
        try Data("{}".utf8).write(to: file)
        let queue = folder.appending(path: "captures.json")
        try Data("{}".utf8).write(to: queue)

        LegacyFiles.removeRecordsCache(at: file)
        LegacyFiles.removeRecordsCache(at: file)

        #expect(!FileManager.default.fileExists(atPath: file.path()))
        #expect(FileManager.default.fileExists(atPath: queue.path()))
        #expect(LegacyFiles.recordsCache.lastPathComponent == "records.json")
    }

    @Test("шторка категорий на размерах для доступности — во весь экран")
    func sheetDetents() {
        #expect(CategorySheetLayout.detents(at: .large) == [.medium, .large])
        #expect(CategorySheetLayout.detents(at: .accessibility1) == [.large])
    }
}
