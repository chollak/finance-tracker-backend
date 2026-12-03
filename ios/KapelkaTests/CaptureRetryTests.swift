import Foundation
import Testing
@testable import Kapelka

@Suite("Повторы без дублей")
struct CaptureRetryTests {
    @Test("ответ потерялся — повтор идёт с тем же clientId, запись одна")
    func retryAfterLostAnswerKeepsClientId() async throws {
        let harness = try QueueHarness(transport: FakeTransport([
            .failure(.timedOut),
            .http(200, body: ServerReply.saved()),
        ]))
        let queue = harness.makeQueue()
        let capture = try await queue.add("кофе 25к")
        await queue.flush()
        harness.clock.advance(by: 3600)
        await queue.flush()

        let id = capture.clientId.uuidString.lowercased()
        #expect(try await harness.transport.sentClientIds() == [id, id])
        #expect(try harness.store.load().captures.map(\.state) == [.sent])
    }

    @Test("две отправки одновременно не шлют одну запись дважды")
    func concurrentFlushesSendEachOnce() async throws {
        let harness = try QueueHarness(transport: FakeTransport(latency: .milliseconds(30)))
        let queue = harness.makeQueue()
        for text in ["кофе 25к", "такси 18к", "обед 60к"] {
            _ = try await queue.add(text)
        }

        await withTaskGroup(of: Void.self) { group in
            for _ in 0..<5 {
                group.addTask { await queue.flush() }
            }
        }

        let ids = try await harness.transport.sentClientIds()
        #expect(await harness.transport.maxInFlight == 1)
        #expect(ids.count == 3)
        #expect(Set(ids).count == 3)
        #expect(try harness.store.load().captures.map(\.state) == [.sent, .sent, .sent])
    }

    @Test("запись, добавленная во время отправки, уходит в ту же отправку")
    func captureAddedWhileSendingIsSent() async throws {
        let answer = Gate()
        let harness = try QueueHarness(transport: FakeTransport([.held(answer, .http(200))]))
        let log = PassLog()
        let queue = harness.makeQueue(onPass: { await log.record($0) })
        _ = try await queue.add("кофе 25к")

        async let sending: Void = queue.flush()
        // The first request is out and waits for its answer: the second phrase comes while it is in flight
        #expect(await eventually { await harness.transport.requests.count == 1 })
        _ = try await queue.add("такси 18к")
        answer.open()
        await queue.flush()
        await sending

        #expect(try harness.store.load().captures.map(\.state) == [.sent, .sent])
        #expect(await harness.transport.requests.count == 2)
        // Both went in the pass that was going: one report on both
        #expect(await log.passes == [[.wrote(try harness.store.load().captures)]])
    }

    @Test("повод отправить, пришедший во время неудачной попытки, даёт ещё одну — а не теряется")
    func triggerDuringFailingPassRetries() async throws {
        let failure = Gate()
        let harness = try QueueHarness(transport: FakeTransport([.held(failure, .failure(.cannotConnectToHost))]))
        let joins = QueueJoins()
        let queue = harness.makeQueue(joins: joins)
        _ = try await queue.add("кофе 25к")

        async let sending: Void = queue.flush()
        #expect(await eventually { await harness.transport.requests.count == 1 })
        // The trigger joins the pass while its request is still out, then the request fails (#340)
        async let trigger: Void = queue.flush()
        #expect(await eventually { joins.count >= 1 })
        failure.open()
        await trigger
        await sending

        #expect(try harness.store.load().captures.map(\.state) == [.sent])
        #expect(await harness.transport.requests.count == 2)
    }

    @Test("capturedAt — время ввода, а не отправки, с часовым поясом телефона")
    func capturedAtIsTimeOfInput() async throws {
        let harness = try QueueHarness(settings: TestSettings(configured: false))
        let queue = harness.makeQueue()
        _ = try await queue.add("кофе 25к")

        harness.clock.advance(by: 2 * 24 * 3600 + 3 * 3600)
        harness.settings.set(ServerConfiguration(baseURL: TestSettings.address, token: TestSettings.token))
        await queue.flush()

        #expect(try await harness.transport.bodies().map(\.capturedAt) == ["2026-10-29T14:32:05+05:00"])
    }

    @Test("отменённая отправка оставляет запись ждать")
    func cancelledSendKeepsWaiting() async throws {
        let harness = try QueueHarness(transport: FakeTransport(latency: .seconds(5)))
        let queue = harness.makeQueue()
        _ = try await queue.add("кофе 25к")

        let sending = Task { await queue.flush() }
        #expect(await eventually { await harness.transport.requests.count == 1 })
        sending.cancel()
        await queue.cancelSending()
        await sending.value

        let captures = try harness.store.load().captures
        #expect(captures.map(\.state) == [.pending])
        #expect(captures.map(\.attempts) == [0])
    }

    @Test("отправка, отменённая ещё до начала, не начинается")
    func cancelledCallerDoesNotStart() async throws {
        let harness = try QueueHarness()
        let queue = harness.makeQueue()
        _ = try await queue.add("кофе 25к")

        let refresh = Task {
            try? await Task.sleep(for: .seconds(5))
            await queue.flush()
        }
        refresh.cancel()
        await refresh.value

        #expect(await harness.transport.requests.isEmpty)
    }
}
