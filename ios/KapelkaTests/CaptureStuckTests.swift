import Foundation
import Testing
@testable import Kapelka

/// «Не уходит» (#610): a record Kapelka answers with its own `500 INTERNAL_ERROR` five times stops being sent,
/// so it no longer holds the queue; «Отправить ещё раз» puts it back with the count from zero, «Убрать» takes it off.
@Suite("Запись, которая не уходит")
struct CaptureStuckTests {
    private static let nested = #"{"success":false,"error":{"code":"INTERNAL_ERROR","message":"Internal server error"}}"#
    private static let flat = #"{"success":false,"error":"Internal server error","code":"INTERNAL_ERROR"}"#

    private static func internalErrors(_ count: Int, body: String = nested) -> [FakeTransport.Reply] {
        Array(repeating: .http(500, body: body), count: count)
    }

    @Test("пятый 500 INTERNAL_ERROR — «Не уходит», следующая запись уходит", arguments: [nested, flat])
    func fifthInternalErrorMarksStuck(body: String) async throws {
        let harness = try QueueHarness(transport: FakeTransport(Self.internalErrors(5, body: body) + [.http(200)]))
        let queue = harness.makeQueue()
        let coffee = try await queue.add("кофе 25к")
        let taxi = try await queue.add("такси 18к")

        for attempt in 1...4 {
            await queue.flush()
            let captures = try harness.store.load().captures
            #expect(captures.map(\.state) == [.pending, .pending])
            #expect(captures.first?.internalErrors == attempt)
        }
        #expect(await harness.transport.requests.count == 4)

        await queue.flush()
        let captures = try harness.store.load().captures
        #expect(captures.map(\.clientId) == [coffee.clientId, taxi.clientId])
        #expect(captures.map(\.state) == [.stuck, .sent])
        #expect(captures.first?.internalErrors == CaptureQueue.internalErrorLimit)
        #expect(captures.first?.mayBeOnServer == true)

        // Marked, it is not sent again by itself
        await queue.flush()
        #expect(await harness.transport.requests.count == 6)
        #expect(QueueStatus.pendingCount(await queue.state()) == 0)
    }

    @Test(
        "сеть, 502, 429, 503 и 500 без кода Kapelka счётчик не увеличивают",
        arguments: [
            FakeTransport.Reply.failure(.notConnectedToInternet),
            .failure(.timedOut),
            .http(502, body: "Bad Gateway"),
            .http(429, body: ServerReply.rateLimited, headers: ["Retry-After": "60"]),
            .http(503, body: ""),
            .http(500, body: "<html>Internal Server Error</html>"),
            .http(500, body: #"{"success":false,"error":{"code":"DATABASE_ERROR","message":"x"}}"#),
        ]
    )
    func otherFailuresDoNotCount(reply: FakeTransport.Reply) async throws {
        let harness = try QueueHarness(transport: FakeTransport(Array(repeating: reply, count: 6)))
        let queue = harness.makeQueue()
        _ = try await queue.add("кофе 25к")

        for _ in 1...6 {
            await queue.flush()
            harness.clock.advance(by: 3600)
        }

        let capture = try #require(try harness.store.load().captures.first)
        #expect(capture.state == .pending)
        #expect(capture.internalErrors == 0)
        #expect(capture.attempts == 6)
    }

    @Test("сеть между ответами 500 не сбрасывает счётчик")
    func networkInBetweenKeepsCount() async throws {
        let harness = try QueueHarness(transport: FakeTransport(
            Self.internalErrors(2) + [.failure(.notConnectedToInternet), .http(502, body: "")] + Self.internalErrors(3)
        ))
        let queue = harness.makeQueue()
        _ = try await queue.add("кофе 25к")

        for _ in 1...7 {
            await queue.flush()
        }

        #expect(try harness.store.load().captures.map(\.state) == [.stuck])
    }

    @Test("«Отправить ещё раз» — снова ждёт, счётчик с нуля, уходит")
    func retrySendsAgain() async throws {
        let harness = try QueueHarness(transport: FakeTransport(Self.internalErrors(6) + [.http(200)]))
        let queue = harness.makeQueue()
        let coffee = try await queue.add("кофе 25к")
        for _ in 1...5 {
            await queue.flush()
        }

        #expect(try await queue.retry(coffee.clientId))
        var capture = try #require(try harness.store.load().captures.first)
        #expect(capture.state == .pending)
        #expect(capture.internalErrors == 0)

        // One more 500 is the first of a new count, not the sixth
        await queue.flush()
        capture = try #require(try harness.store.load().captures.first)
        #expect(capture.state == .pending)
        #expect(capture.internalErrors == 1)

        await queue.flush()
        #expect(try harness.store.load().captures.map(\.state) == [.sent])
        // The same clientId every time: a repeat after a 500 that wrote the record writes nothing new (FT-106)
        let id = coffee.clientId.uuidString.lowercased()
        #expect(try await harness.transport.sentClientIds() == Array(repeating: id, count: 7))
        // Only a record that does not go is sent again this way
        #expect(try await queue.retry(coffee.clientId) == false)
    }

    @Test("«Убрать» — запись уходит с телефона, с пометкой, что она уже уходила на сервер")
    func removeTakesItOff() async throws {
        let harness = try QueueHarness(transport: FakeTransport(Self.internalErrors(5)))
        let queue = harness.makeQueue()
        let coffee = try await queue.add("кофе 25к")
        for _ in 1...5 {
            await queue.flush()
        }

        let removed = try #require(try await queue.remove(coffee.clientId))
        #expect(removed.mayBeOnServer)
        #expect(CaptureRow.deleteNote(removed) == "Удалено. Запись уже уходила на сервер — проверьте «Записи»")
        #expect(try harness.store.load().captures.isEmpty)
    }

    @Test("отмеченная не теряется среди 50 последних отправленных")
    func stuckIsNotTrimmed() async throws {
        let harness = try QueueHarness(transport: FakeTransport(Self.internalErrors(5)))
        let queue = harness.makeQueue()
        let coffee = try await queue.add("кофе 25к")
        for _ in 1...5 {
            await queue.flush()
        }
        for index in 0...CaptureQueue.keptFinished {
            _ = try await queue.add("такси \(index)")
            await queue.flush()
        }

        let captures = try harness.store.load().captures
        #expect(captures.first?.clientId == coffee.clientId)
        #expect(captures.first?.state == .stuck)
        #expect(captures.count { $0.state == .sent } == CaptureQueue.keptFinished)
    }

    @Test("очередь, сохранённая до #610, читается: счётчик ноль")
    func oldFileReads() throws {
        let json = """
            {"captures":[{"attempts":3,"capturedAt":815000000,"clientId":"3903229C-4ACB-4547-8620-13DC3B9FAA9E",\
            "state":"pending","text":"кофе 25к","timeZoneIdentifier":"Asia/Tashkent"}],"tokenRefused":false}
            """
        let state = try JSONDecoder().decode(QueueState.self, from: Data(json.utf8))

        let capture = try #require(state.captures.first)
        #expect(capture.state == .pending)
        #expect(capture.attempts == 3)
        #expect(capture.internalErrors == 0)
    }

    @Test("состояние, которого эта сборка не знает, — «Не уходит», ждущие остаются")
    func unknownStateReadsAsStuck() throws {
        let json = """
            {"captures":[{"capturedAt":815000000,"clientId":"3903229C-4ACB-4547-8620-13DC3B9FAA9E",\
            "state":"parked","text":"кофе 25к","timeZoneIdentifier":"Asia/Tashkent"},\
            {"capturedAt":815000060,"clientId":"0E1F2A3B-4C5D-4E6F-8A9B-0C1D2E3F4A5B",\
            "state":"pending","text":"такси 18к","timeZoneIdentifier":"Asia/Tashkent"}],"tokenRefused":false}
            """
        let state = try JSONDecoder().decode(QueueState.self, from: Data(json.utf8))

        #expect(state.captures.map(\.text) == ["кофе 25к", "такси 18к"])
        #expect(state.captures.map(\.state) == [.stuck, .pending])
    }

    @Test("одна битая запись в файле не роняет остальные")
    func brokenCaptureLeftOut() throws {
        let json = """
            {"captures":[{"capturedAt":815000000,"clientId":"не uuid",\
            "state":"pending","text":"кофе 25к","timeZoneIdentifier":"Asia/Tashkent"},\
            {"capturedAt":815000060,"clientId":"0E1F2A3B-4C5D-4E6F-8A9B-0C1D2E3F4A5B",\
            "state":"pending","text":"такси 18к","timeZoneIdentifier":"Asia/Tashkent"}],"tokenRefused":true}
            """
        let state = try JSONDecoder().decode(QueueState.self, from: Data(json.utf8))

        #expect(state.captures.map(\.text) == ["такси 18к"])
        #expect(state.captures.map(\.state) == [.pending])
        #expect(state.tokenRefused)
    }

    @Test("«Не уходит» и счётчик переживают перезапуск")
    func stuckSurvivesRestart() async throws {
        let harness = try QueueHarness(transport: FakeTransport(Self.internalErrors(5)))
        let queue = harness.makeQueue()
        _ = try await queue.add("кофе 25к")
        for _ in 1...5 {
            await queue.flush()
        }

        let reopened = harness.makeQueue()
        await reopened.flush()
        #expect(await reopened.state().captures.map(\.state) == [.stuck])
        #expect(await harness.transport.requests.count == 5)
    }

    // MARK: On the screen

    private static let inputTime = Date(timeIntervalSince1970: 1_793_266_325)

    private static func stuck(_ text: String, minutesLater: Double = 0) -> Capture {
        var capture = Capture(
            clientId: UUID(),
            text: text,
            capturedAt: inputTime.addingTimeInterval(minutesLater * 60),
            timeZoneIdentifier: "Asia/Tashkent"
        )
        capture.state = .stuck
        capture.attempts = 5
        capture.internalErrors = 5
        capture.mayBeOnServer = true
        return capture
    }

    private static var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tashkent")!
        return calendar
    }

    @Test("в списке — «Не уходит», почему, «Отправить ещё раз» и «Убрать»")
    func row() throws {
        let rows = CaptureRow.needingAttention(
            [Self.stuck("кофе 25к")], sendingId: nil, now: Self.inputTime, calendar: Self.calendar
        )
        let row = try #require(rows.first)

        #expect(row.kind == .stuck)
        #expect(row.status == "Не уходит · 14:32")
        #expect(row.reason == "Сервер 5 раз ответил ошибкой")
        #expect(row.canRetry)
        #expect(row.canRemove)
        #expect(row.canDelete == false)
        #expect(row.canDismiss == false)
    }

    @Test("карточка последней фразы — «Не уходит», «Отправить ещё раз» и «Убрать»")
    func card() throws {
        let capture = Self.stuck("кофе 25к")
        var state = QueueState()
        state.captures = [capture]
        let phrase = try #require(LastPhrase.of(
            state, LastPhrase.Context(configured: true, now: Self.inputTime, calendar: Self.calendar)
        ))

        #expect(phrase.lines.map(\.kind) == [.stuck])
        #expect(phrase.lines.first?.text == "Не уходит — сервер 5 раз ответил ошибкой")
        #expect(phrase.offersRetry)
        #expect(phrase.offersSendNow == false)
        #expect(phrase.deletion == .stuck(capture.clientId))
    }

    @Test("«Отправить очередь» говорит о той, что не уходит")
    func queueAnswer() {
        var state = QueueState()
        state.captures = [Self.stuck("кофе 25к")]

        #expect(QueueStatus.afterSending(state, configured: true, now: Self.inputTime)
            == "Не уходит: 1 — отправьте ещё раз или уберите на «Записать»")
    }
}
