import Foundation
import Testing
@testable import Kapelka

/// «Удалить» on the card of «Записать» (FT-252) by the phrase's state: waiting — off the phone, as the swipe on
/// «Записать»; on its way — no button; written — a deletion of each record into the queue through «Записи»' list (#483), «Вернуть» on the shared
/// bar brings them all back, and after the bar the card says «Удалено». The card survives a restart; after a lost
/// answer it names the account by `accountId`.
@MainActor
@Suite("Записать: карточка — удалить, вернуть, перезапуск")
struct LastPhraseCardTests {
    private static let breadId = "c4b400f6-62a2-4fd0-8624-b71d7dcd23fa"
    private static let petrolId = "9df8b6e3-e460-4377-83cb-8c31806cf31b"
    private static let bread = RecordsReply.record(
        id: breadId, date: "2026-11-01", createdAt: "2026-11-01T09:00:01.000Z", description: "хлеб"
    )
    private static let petrol = RecordsReply.record(
        id: petrolId, date: "2026-11-01", createdAt: "2026-11-01T09:00:00.000Z", description: "бензин"
    )
    private static let phrase = "хлеб 5к и бензин 200к картой"

    private let timer = ManualTimer()
    private let suite = "ft252-tests-\(UUID().uuidString)"

    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tashkent")!
        return calendar
    }

    /// Everything a card runs on; `card()` again over the same parts is the app started anew. «Записи» read the copy
    /// on the phone and delete through the queue (#483). The accounts after a lost answer: in the app the copy's
    /// (`OfflineCopy.recordAccounts`), here `routes`, so a test can have them missing.
    @MainActor
    private final class Parts {
        let offline: OfflineHarness
        let routes: RoutedTransport
        let list: RecordsList
        let memory: LastPhraseMemory
        let accountsAsked = Counter()

        init(offline: OfflineHarness, routes: RoutedTransport, list: RecordsList, memory: LastPhraseMemory) {
            self.offline = offline
            self.routes = routes
            self.list = list
            self.memory = memory
        }

        var capture: CaptureQueue { offline.queue }
        var queue: QueueHarness { offline.queues }
    }

    /// The account of `CaptureReplyBodies.breadAndPetrol`.
    private static let card = "3cacdec0-0136-11a2-62a2-12e4e96411cf"

    /// `accountInCopy`: the copy has the phrase's account, so its records go into the copy when written.
    private func parts(
        capture replies: [FakeTransport.Reply] = [],
        routes: RoutedTransport = RoutedTransport(),
        accountInCopy: Bool = true,
        edits: [FakeTransport.Reply] = []
    ) async throws -> Parts {
        let offline = try OfflineHarness(phrases: replies, edits: edits)
        if accountInCopy {
            await offline.server.putAccount(Self.card)
        }
        try await offline.seeded([])
        let timer = timer
        let list = offline.makeList(calendar: calendar, wait: { await timer.wait($0) })
        let defaults = try #require(UserDefaults(suiteName: suite))
        return Parts(offline: offline, routes: routes, list: list, memory: LastPhraseMemory(defaults: defaults))
    }

    private func card(
        _ parts: Parts,
        apply: @escaping @Sendable (JSONValue) async -> Result<AskAnswer, RecordsFailure> = { _ in .failure(.notConfigured) }
    ) async -> LastPhraseCard {
        let settings = parts.offline.settings
        let client = RecordsClient(configuration: { settings.recordsAccess }, transport: parts.routes)
        let asked = parts.accountsAsked
        let card = LastPhraseCard(
            queue: parts.capture,
            records: parts.list,
            memory: parts.memory,
            accounts: {
                await asked.add()
                return try? await client.accounts()
            },
            apply: apply
        )
        card.queueChanged(await parts.capture.state())
        return card
    }

    private func shown(_ card: LastPhraseCard, at now: Date = Date()) -> LastPhrase? {
        card.shown(configured: true, saving: nil, now: now, calendar: calendar)
    }

    private func texts(_ card: LastPhraseCard) -> [String] {
        shown(card)?.lines.map(\.text) ?? []
    }

    private func refresh(_ card: LastPhraseCard, _ parts: Parts) async {
        card.queueChanged(await parts.capture.state())
    }

    private func cleanUp() {
        UserDefaults.standard.removePersistentDomain(forName: suite)
    }

    // MARK: Waiting

    @Test("ждёт — «Удалить» убирает с телефона: на сервер не уйдёт, карточка «Удалено с телефона», и после перезапуска")
    func removeWaiting() async throws {
        defer { cleanUp() }
        let parts = try await parts(capture: [.failure(.notConnectedToInternet)])
        _ = try await parts.capture.add("кофе 25к")
        await parts.capture.flush()
        let card = await card(parts)
        let id = try #require(shown(card)?.id)
        #expect(shown(card)?.deletion == .fromPhone(id))

        await card.delete(.fromPhone(id))

        // At once, before the queue's next state reaches the screen. Without a network the request never left the
        // phone: nothing to check in «Записи» (FT-256)
        #expect(texts(card) == ["Удалено с телефона"])
        await refresh(card, parts)
        #expect(await parts.capture.state().captures.isEmpty)
        #expect(shown(card)?.heard == "«кофе 25к»")
        #expect(shown(card)?.deletion == nil)

        let restarted = await self.card(parts)
        #expect(texts(restarted) == ["Удалено с телефона"])

        _ = try await parts.capture.add("такси 18к")
        await refresh(restarted, parts)
        #expect(shown(restarted)?.heard == "«такси 18к»")
    }

    @Test("ждёт после таймаута — «Удалено с телефона — она уже уходила на сервер», и после перезапуска (FT-256)")
    func removeAfterNoAnswer() async throws {
        defer { cleanUp() }
        let parts = try await parts(capture: [.failure(.notConnectedToInternet), .failure(.timedOut), .failure(.notConnectedToInternet)])
        _ = try await parts.capture.add("кофе 25к")
        // Timed out once among attempts without a network: the server may have written it
        await parts.capture.flush()
        await parts.capture.flush()
        await parts.capture.flush()
        let card = await card(parts)
        let id = try #require(shown(card)?.id)
        #expect(texts(card) == ["Нет связи — уйдёт, когда появится сеть"])

        await card.delete(.fromPhone(id))

        #expect(texts(card) == ["Удалено с телефона — она уже уходила на сервер, проверьте «Записи»"])
        let restarted = await self.card(parts)
        #expect(texts(restarted) == ["Удалено с телефона — она уже уходила на сервер, проверьте «Записи»"])
    }

    @Test("команда ассистента: «Удалить» → «Удалил» и «Отменить» → «Вернул как было», без кнопок (#896)")
    func assistantButtons() async throws {
        defer { cleanUp() }
        let parts = try await parts(capture: [.http(200, body: CaptureReplyBodies.deleteTaxiCommand)])
        _ = try await parts.capture.add("удали вчерашнее такси")
        await parts.capture.flush()
        let undo = JSONValue.object(["kind": .string("restore"), "ids": .array([.string("tx-1")])])
        let card = await card(parts) { action in
            if action == undo { return .success(AskAnswer(answer: "Вернул как было.", asOf: "2026-12-08")) }
            return .success(AskAnswer(answer: "Удалил «Такси».", asOf: "2026-12-08", done: AssistantDone(undo: undo)))
        }
        let confirm = try #require(shown(card)?.assistant?.confirm)
        #expect(texts(card) == ["Удалить «Такси · 24 000 сум · вчера»?"])

        await card.act(confirm.action)
        #expect(texts(card) == ["Удалил «Такси»."])
        #expect(shown(card)?.assistant?.undo == undo)

        await card.act(undo, undoing: true)
        #expect(texts(card) == ["Вернул как было."])
        #expect(shown(card)?.assistant == nil)
    }

    @Test("команда ассистента: нажатие не прошло — причина под ответом, кнопка остаётся (#896)")
    func assistantButtonFails() async throws {
        defer { cleanUp() }
        let parts = try await parts(capture: [.http(200, body: CaptureReplyBodies.deleteTaxiCommand)])
        _ = try await parts.capture.add("удали вчерашнее такси")
        await parts.capture.flush()
        let card = await card(parts) { _ in .failure(.later(.offline)) }
        let confirm = try #require(shown(card)?.assistant?.confirm)

        await card.act(confirm.action)

        #expect(shown(card)?.note?.hasPrefix("Не получилось: ") == true)
        #expect(shown(card)?.assistant?.confirm?.label == "Удалить")
    }

    @Test("отметка «удалено с телефона», сохранённая до FT-256, читается")
    func marksBeforeTheFlag() throws {
        let older = #"{"clientId":"3903229C-4ACB-4547-8620-13DC3B9FAA9E","deleted":[],"#
            + #""removed":{"capturedAt":815000000,"text":"кофе 25к","triedBefore":true}}"#

        let marks = try JSONDecoder().decode(LastPhraseMarks.self, from: Data(older.utf8))

        #expect(marks.removed?.mayBeOnServer == true)
        #expect(marks.removed?.text == "кофе 25к")
    }

    @Test("запрос ушёл между показом и нажатием — не удаляет, говорит почему")
    func removeWhileSending() async throws {
        defer { cleanUp() }
        let parts = try await parts(capture: [.hang])
        let capture = try await parts.capture.add("кофе 25к")
        let sending = Task { await parts.capture.flush() }
        defer { sending.cancel() }
        #expect(await eventually { await parts.capture.state().sendingId == capture.clientId })
        let card = await card(parts)

        await card.delete(.fromPhone(capture.clientId))

        #expect(await parts.capture.state().captures.count == 1)
        #expect(shown(card)?.note == "Уже отправляется — удалить можно, когда запишется")
        #expect(texts(card) == ["Отправляю…"])
    }

    // MARK: Written

    private func writtenParts(accountInCopy: Bool = true, edits: [FakeTransport.Reply] = []) async throws -> Parts {
        let parts = try await parts(
            capture: [.http(200, body: CaptureReplyBodies.breadAndPetrol)],
            accountInCopy: accountInCopy,
            edits: edits
        )
        _ = try await parts.capture.add(Self.phrase)
        await parts.capture.flush()
        return parts
    }

    private static let both = [
        RecordsNotice.Item(id: breadId, title: "хлеб"),
        RecordsNotice.Item(id: petrolId, title: "бензин"),
    ]

    @Test("записано — удаление каждой записи в очередь, плашка «Удалено 2 · Вернуть»; плашка ушла — «Удалено», и после перезапуска")
    func deleteWritten() async throws {
        defer { cleanUp() }
        let parts = try await writtenParts()
        let card = await card(parts)
        #expect(shown(card)?.deletion == .onServer(Self.both))

        await card.delete(.onServer(Self.both))

        // Into the queue, next to the phrases (#483): they go with the queue's next pass
        #expect(await parts.capture.state().operations.map(\.recordId) == [Self.breadId, Self.petrolId])
        #expect(parts.list.notice?.text == "Удалено 2")
        #expect(parts.list.notice?.restorable == [Self.breadId, Self.petrolId])
        // «Вернуть» is on the bar: the lines stay as written, nothing to open or delete
        #expect(texts(card) == [
            "Записал: хлеб · Продукты? · −5\u{00A0}000\u{00A0}сум · Карта",
            "Записал: бензин · Транспорт · −200\u{00A0}000\u{00A0}сум · Карта",
        ])
        #expect(shown(card)?.deletion == nil)
        #expect(shown(card)?.lines.compactMap(\.record) == [])

        #expect(await eventually { timer.durations == [.seconds(5)] })
        timer.fire()
        #expect(await eventually { @MainActor in parts.list.notice == nil })
        #expect(texts(card) == [
            "Удалено: хлеб · Продукты? · −5\u{00A0}000\u{00A0}сум · Карта",
            "Удалено: бензин · Транспорт · −200\u{00A0}000\u{00A0}сум · Карта",
        ])

        let restarted = await self.card(parts)
        #expect(shown(restarted)?.lines.map(\.kind) == [.deleted, .deleted])
        #expect(shown(restarted)?.deletion == nil)
    }

    @Test("«Вернуть» возвращает все записи фразы — карточка снова «Записал» с «Удалить»; в очереди ничего")
    func restoreAll() async throws {
        defer { cleanUp() }
        let parts = try await writtenParts()
        let card = await card(parts)
        await card.delete(.onServer(Self.both))

        await parts.list.restoreDeleted()

        #expect(parts.list.notice == nil)
        #expect(shown(card)?.lines.map(\.kind) == [.written, .written])
        #expect(shown(card)?.lines.compactMap(\.record) == [Self.breadId, Self.petrolId])
        #expect(shown(card)?.deletion == .onServer(Self.both))
        #expect(parts.memory.marks?.deleted == [])
        #expect(await parts.capture.state().operations.isEmpty)
    }

    @Test("без связи — удаляет так же: записей нет в «Записях», удаление ждёт сети (#483)")
    func deleteOffline() async throws {
        defer { cleanUp() }
        let parts = try await writtenParts(edits: [.failure(.notConnectedToInternet)])
        let card = await card(parts)

        await card.delete(.onServer(Self.both))
        await parts.capture.flush()

        #expect(parts.list.notice?.text == "Удалено 2")
        #expect(parts.list.titles.isEmpty)
        #expect(await parts.capture.state().operations.count == 2)
    }

    @Test("записей нет в копии (удалены где-то ещё) — «Запись уже удалена», карточка «Удалено» сразу")
    func deleteGone() async throws {
        defer { cleanUp() }
        let parts = try await writtenParts(accountInCopy: false)
        let card = await card(parts)

        await card.delete(.onServer(Self.both))

        #expect(parts.list.notice?.text == "Запись уже удалена")
        #expect(shown(card)?.lines.map(\.kind) == [.deleted, .deleted])
        #expect(shown(card)?.deletion == nil)
    }

    @Test("свайп во «Записях» по записи фразы — карточка тоже «Удалено» после плашки")
    func swipeInRecords() async throws {
        defer { cleanUp() }
        let parts = try await writtenParts()
        let card = await card(parts)
        await parts.list.reload()

        await parts.list.delete(Self.breadId)
        #expect(await eventually { timer.durations.count == 1 })
        timer.fire()
        #expect(await eventually { @MainActor in parts.list.notice == nil })

        #expect(shown(card)?.lines.map(\.kind) == [.deleted, .written])
        #expect(shown(card)?.deletion == .onServer([RecordsNotice.Item(id: Self.petrolId, title: "бензин")]))
    }

    @Test("новая фраза — отметки прошлой не действуют")
    func newPhrase() async throws {
        defer { cleanUp() }
        let parts = try await writtenParts()
        let card = await card(parts)
        await card.delete(.onServer(Self.both))

        _ = try await parts.capture.add("кофе 25к")
        await refresh(card, parts)

        #expect(shown(card)?.heard == "«кофе 25к»")
        #expect(shown(card)?.lines.map(\.kind) == [.sending])
    }

    // MARK: Voice

    @Test("голос: фраза в кавычках и «Отправляю…», пока фраза пишется на телефон; ответ сервера — «Записал: …»")
    func voice() async throws {
        defer { cleanUp() }
        let parts = try await parts(capture: [.http(200, body: CaptureReplyBodies.coffee)])
        let card = await card(parts)
        let speech = FakeSpeech()
        let gate = Gate()
        let queue = parts.capture
        let voice = VoiceCapture(
            system: speech, listener: speech, pause: .milliseconds(150), silenceAtStart: .seconds(5)
        ) { phrase in
            try await gate.wait()
            try await queue.add(phrase)
        }
        // As `AppModel.lastPhrase` reads the microphone
        func shownNow() -> LastPhrase? {
            card.shown(
                configured: true, saving: voice.phase == .saving ? voice.transcript : nil, now: Date(), calendar: calendar
            )
        }

        voice.start()
        #expect(await eventually { await speech.isListening })
        speech.hear("кофе 45")
        #expect(await eventually { @MainActor in voice.phase == .saving })
        #expect(shownNow()?.heard == "«кофе 45»")
        #expect(shownNow()?.lines.map(\.text) == ["Отправляю…"])

        gate.open()
        #expect(await eventually { @MainActor in voice.phase == .idle })
        await queue.flush()
        await refresh(card, parts)
        #expect(shownNow()?.heard == "«кофе 45»")
        #expect(shownNow()?.lines.map(\.text) == ["Записал: кофе · Кафе · −45\u{00A0}000\u{00A0}сум · Карта"])
    }

    // MARK: After a lost answer

    @Test("повтор без имени счёта — имена счетов спрашиваются один раз на фразу")
    func accountsForRepeat() async throws {
        defer { cleanUp() }
        let parts = try await parts(
            capture: [.failure(.timedOut), .http(200, body: Self.breadAndPetrolRepeated)],
            routes: RoutedTransport(accounts: [
                .http(200, body: RecordsReply.accounts([RecordsReply.account(id: "3cacdec0-0136-11a2-62a2-12e4e96411cf")])),
            ])
        )
        _ = try await parts.capture.add(Self.phrase)
        await parts.capture.flush()
        let card = await card(parts)
        #expect(await parts.accountsAsked.count == 0)

        await parts.capture.flush()
        await refresh(card, parts)
        await refresh(card, parts)

        #expect(await eventually { @MainActor in
            self.texts(card).first == "Записал: хлеб · Продукты · −5\u{00A0}000\u{00A0}сум · Карта"
        })
        #expect(await parts.accountsAsked.count == 1)
        #expect(shown(card)?.footnote == LastPhrase.repeatedFootnote)
    }

    @Test("имена счетов не пришли — следующий отчёт очереди спрашивает снова")
    func accountsAgainAfterFailure() async throws {
        defer { cleanUp() }
        let parts = try await parts(
            capture: [.http(200, body: Self.breadAndPetrolRepeated)],
            routes: RoutedTransport(accounts: [
                .failure(.notConnectedToInternet),
                .http(200, body: RecordsReply.accounts([RecordsReply.account(id: "3cacdec0-0136-11a2-62a2-12e4e96411cf")])),
            ])
        )
        _ = try await parts.capture.add(Self.phrase)
        await parts.capture.flush()
        let card = await card(parts)
        #expect(await eventually { await parts.accountsAsked.count == 1 })

        // Each state of the queue asks again until the names come
        #expect(await eventually { @MainActor in
            await self.refresh(card, parts)
            return self.texts(card).first == "Записал: хлеб · Продукты · −5\u{00A0}000\u{00A0}сум · Карта"
        })
        #expect(await parts.accountsAsked.count == 2)

        await refresh(card, parts)
        #expect(await parts.accountsAsked.count == 2)
    }

    /// A long queue: the server wrote the first phrase, and the time ran out on the second — the PC answered, so not
    /// «Сервер не ответил».
    @Test("сервер в проходе ответил, время кончилось — «Уйдёт позже»; «Отправить сейчас» отправляет (#219, #249)")
    func waitingAfterAnswerInThePass() async throws {
        defer { cleanUp() }
        let parts = try await parts(capture: [.http(200), .hang])
        _ = try await parts.capture.add("кофе 25к")
        _ = try await parts.capture.add("такси 18к")
        _ = try await parts.capture.add("хлеб 5к")
        // The background's time runs out while the second request waits for its answer
        let background = Task { await parts.capture.flush() }
        #expect(await eventually { await parts.queue.transport.requests.count == 2 })
        background.cancel()
        await parts.capture.cancelSending()
        await background.value

        let card = await card(parts)
        #expect(await parts.capture.state().wait == nil)
        #expect(shown(card)?.heard == "«хлеб 5к»")
        #expect(texts(card) == ["Уйдёт позже"])
        #expect(shown(card)?.offersSendNow == true)

        // «Отправить сейчас» is the queue's pass (`AppModel.sendNow`); the server answers now
        await parts.capture.flush()
        await refresh(card, parts)
        #expect(texts(card) == ["Записал: Кофе · 25 000 сум"])
        #expect(await parts.queue.transport.requests.count == 4)
    }

    @Test("без связи удалил с телефона, связь вернулась, новая фраза — «Отправляю…», а не прежняя «нет связи»")
    func newPhraseAfterRemovedOffline() async throws {
        defer { cleanUp() }
        let parts = try await parts(capture: [.failure(.notConnectedToInternet)])
        let first = try await parts.capture.add("кофе 25к")
        await parts.capture.flush()
        let card = await card(parts)
        #expect(texts(card) == ["Нет связи — уйдёт, когда появится сеть"])

        await card.delete(.fromPhone(first.clientId))
        _ = try await parts.capture.add("такси 18к")
        await refresh(card, parts)

        #expect(shown(card)?.heard == "«такси 18к»")
        #expect(texts(card) == ["Отправляю…"])
        #expect(shown(card)?.offersSendNow == false)
    }

    // MARK: Seen settled (#884)

    /// The sheet «Записать» opened: the card it shows.
    private func open(_ card: LastPhraseCard) -> LastPhrase? {
        card.sheetOpened(current: shown(card))
        return card.onSheet(shown(card))
    }

    @Test("записано и показано на «Записать» — при следующем открытии карточки нет, и после перезапуска; новая фраза — есть")
    func settledSeenGoes() async throws {
        defer { cleanUp() }
        let parts = try await parts(capture: [
            .http(200, body: CaptureReplyBodies.breadAndPetrol),
            .failure(.notConnectedToInternet),
        ])
        _ = try await parts.capture.add(Self.phrase)
        await parts.capture.flush()
        let card = await card(parts)

        #expect(open(card)?.lines.map(\.kind) == [.written, .written])
        // While the sheet is open it stays
        #expect(card.onSheet(shown(card))?.heard == "«\(Self.phrase)»")
        #expect(open(card) == nil)
        #expect(open(await self.card(parts)) == nil)
        // Not hidden elsewhere: VoiceOver reads the card unfiltered
        #expect(shown(card)?.heard == "«\(Self.phrase)»")

        _ = try await parts.capture.add("такси 18к")
        await parts.capture.flush()
        await refresh(card, parts)
        #expect(card.onSheet(shown(card))?.heard == "«такси 18к»")
        #expect(open(card)?.heard == "«такси 18к»")
    }

    @Test("ответ пришёл, пока «Записать» была закрыта — показывается при следующем открытии, а потом уходит")
    func answerWhileClosedShownOnce() async throws {
        defer { cleanUp() }
        let parts = try await parts(capture: [
            .failure(.notConnectedToInternet),
            .http(200, body: CaptureReplyBodies.breadAndPetrol),
        ])
        _ = try await parts.capture.add(Self.phrase)
        await parts.capture.flush()
        let card = await card(parts)
        #expect(open(card)?.lines.map(\.text) == ["Нет связи — уйдёт, когда появится сеть"])

        await parts.capture.flush()
        await refresh(card, parts)

        #expect(open(card)?.lines.map(\.kind) == [.written, .written])
        #expect(open(card) == nil)
    }

    @Test("ждёт отправки — видна при каждом открытии")
    func waitingStays() async throws {
        defer { cleanUp() }
        let parts = try await parts(capture: [.failure(.notConnectedToInternet)])
        _ = try await parts.capture.add("кофе 25к")
        await parts.capture.flush()
        let card = await card(parts)

        #expect(open(card)?.heard == "«кофе 25к»")
        #expect(open(card)?.heard == "«кофе 25к»")
        #expect(parts.memory.seen == nil)
    }

    /// «хлеб 5к и бензин 200к картой» sent again after a lost answer: the records from the database, without the
    /// account's name and the assumptions (`breadAndPetrolRepeatedAfterDeletion` without the deletion).
    private static let breadAndPetrolRepeated = CaptureReplyBodies.breadAndPetrolRepeatedAfterDeletion
        .replacingOccurrences(of: #","deletedAt":"2026-10-31T21:31:57.397Z""#, with: "")
}

private actor Counter {
    private(set) var count = 0

    func add() {
        count += 1
    }
}
