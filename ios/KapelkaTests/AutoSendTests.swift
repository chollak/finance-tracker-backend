import Foundation
import Testing
@testable import Kapelka

/// The network path as the test switches it.
final class FakePathWatcher: PathWatching, @unchecked Sendable {
    private let lock = NSLock()
    private var handler: (@Sendable (Bool) -> Void)?

    func start(onChange: @escaping @Sendable (Bool) -> Void) {
        lock.withLock { handler = onChange }
    }

    func emit(satisfied: Bool) {
        lock.withLock { handler }?(satisfied)
    }
}

/// Background refresh requests as the test sees them.
final class FakeRefreshScheduler: RefreshScheduling, @unchecked Sendable {
    enum Call: Equatable {
        case submit(String, Date)
        case cancel(String)
    }

    private let lock = NSLock()
    private var recorded: [Call] = []

    var calls: [Call] { lock.withLock { recorded } }

    func submit(identifier: String, earliestBeginDate: Date) throws {
        lock.withLock { recorded.append(.submit(identifier, earliestBeginDate)) }
    }

    func cancel(identifier: String) {
        lock.withLock { recorded.append(.cancel(identifier)) }
    }
}

/// How `AutoSender` took each path, in order: `false` — no connection, nothing tried; `true` — the queue was sent.
final class PathsHandled: @unchecked Sendable {
    private let lock = NSLock()
    private var recorded: [Bool] = []

    var paths: [Bool] { lock.withLock { recorded } }

    func record(_ sent: Bool) {
        lock.withLock { recorded.append(sent) }
    }
}

@Suite("Очередь уходит сама")
struct AutoSendTests {
    @Test("появилась сеть при открытом приложении — очередь уходит")
    func sendsWhenNetworkAppears() async throws {
        let harness = try QueueHarness(transport: FakeTransport(latency: .milliseconds(20)))
        let queue = harness.makeQueue()
        for text in ["кофе 25к", "такси 18к", "обед 60к"] {
            try await queue.add(text)
        }
        let watcher = FakePathWatcher()
        let handled = PathsHandled()
        AutoSender(watcher: watcher, queue: queue, handled: { handled.record($0) }).start()

        // The sender says how it took the path, so the test waits for that instead of a sleep (#564): a start
        // without the network would report `true` after sending, never `false`
        watcher.emit(satisfied: false)
        #expect(await eventually { handled.paths == [false] })
        #expect(await harness.transport.requests.isEmpty)

        watcher.emit(satisfied: true)
        #expect(await eventually { handled.paths == [false, true] })
        #expect(try harness.store.load().captures.map(\.state) == [.sent, .sent, .sent])
        #expect(await harness.transport.requests.count == 3)
    }

    @Test("новая сеть при той же связи (включился Tailscale) — ещё попытка")
    func triesAgainOnEveryNewPath() async throws {
        let harness = try QueueHarness(transport: FakeTransport([.failure(.cannotConnectToHost)]))
        let queue = harness.makeQueue()
        try await queue.add("кофе 25к")
        let watcher = FakePathWatcher()
        AutoSender(watcher: watcher, queue: queue).start()

        watcher.emit(satisfied: true)
        #expect(await eventually { await harness.transport.requests.count == 1 })
        watcher.emit(satisfied: true)
        #expect(try await eventually { try harness.store.load().captures.map(\.state) == [.sent] })
    }
}

@Suite("Отправка в фоне")
struct BackgroundSendTests {
    private func makeBackground(
        _ harness: QueueHarness,
        queue: CaptureQueue,
        scheduler: FakeRefreshScheduler,
        budget: Duration = .seconds(25)
    ) -> BackgroundSend {
        let clock = harness.clock
        return BackgroundSend(queue: queue, scheduler: scheduler, now: { clock.now }, budget: budget)
    }

    @Test("уход с экрана: сначала услышанное, потом отправка в том же бюджете; записанное до срока — в отчёте прохода")
    func leavingKeepsToBudget() async throws {
        let harness = try QueueHarness(transport: FakeTransport([.http(200, body: CaptureReplyBodies.coffee), .hang]))
        let log = PassLog()
        let queue = harness.makeQueue(onPass: { await log.record($0) })
        try await queue.add("кофе 45")
        let scheduler = FakeRefreshScheduler()

        let started = ContinuousClock.now
        await makeBackground(harness, queue: queue, scheduler: scheduler, budget: .milliseconds(200)).afterLeaving {
            // What the microphone heard is on disk before anything is sent
            _ = try? await queue.add("такси 18к")
        }

        // The PC asleep on the second phrase does not keep the app past the time iOS gives
        #expect(ContinuousClock.now - started < .seconds(2))
        let captures = try harness.store.load().captures
        #expect(captures.map(\.text) == ["кофе 45", "такси 18к"])
        #expect(captures.map(\.state) == [.sent, .pending])
        let wrote = await log.passes.flatMap { $0 }.flatMap { event -> [String] in
            if case let .wrote(written) = event { written.map(\.text) } else { [] }
        }
        #expect(wrote == ["кофе 45"])
        #expect(scheduler.calls.last == .submit("kapelka.send-queue", harness.clock.now.addingTimeInterval(15 * 60)))
    }

    @Test("сервер молчит дольше времени фона — отправка обрывается сама, следующее обновление запрошено")
    func refreshStopsWithinBudget() async throws {
        let harness = try QueueHarness(transport: FakeTransport(latency: .seconds(10)))
        let queue = harness.makeQueue()
        try await queue.add("кофе 25к")
        let scheduler = FakeRefreshScheduler()

        let started = ContinuousClock.now
        await makeBackground(harness, queue: queue, scheduler: scheduler, budget: .milliseconds(200)).run()

        #expect(ContinuousClock.now - started < .seconds(2))
        #expect(try harness.store.load().captures.map(\.state) == [.pending])
        #expect(scheduler.calls == [.submit("kapelka.send-queue", harness.clock.now.addingTimeInterval(15 * 60))])
    }

    @Test("ушло в фон с ждущими — просим iOS разбудить не раньше чем через 15 минут")
    func schedulesWhilePending() async throws {
        let harness = try QueueHarness(settings: TestSettings(configured: false))
        let queue = harness.makeQueue()
        try await queue.add("кофе 25к")
        let scheduler = FakeRefreshScheduler()

        await makeBackground(harness, queue: queue, scheduler: scheduler).schedule()

        #expect(scheduler.calls == [.submit("kapelka.send-queue", harness.clock.now.addingTimeInterval(15 * 60))])
    }

    @Test("ждущих нет — запрос на фон снимается")
    func cancelsWhenNothingWaits() async throws {
        let harness = try QueueHarness()
        let scheduler = FakeRefreshScheduler()

        await makeBackground(harness, queue: harness.makeQueue(), scheduler: scheduler).schedule()

        #expect(scheduler.calls == [.cancel("kapelka.send-queue")])
    }

    @Test("фоновое обновление отправляет очередь; всё ушло — следующее не нужно")
    func refreshSendsQueue() async throws {
        let harness = try QueueHarness()
        let queue = harness.makeQueue()
        try await queue.add("кофе 25к")
        try await queue.add("такси 18к")
        let scheduler = FakeRefreshScheduler()

        await makeBackground(harness, queue: queue, scheduler: scheduler).run()

        #expect(try harness.store.load().captures.map(\.state) == [.sent, .sent])
        #expect(scheduler.calls == [.cancel("kapelka.send-queue")])
    }

    @Test("сервер не ответил в фоне — просим следующее обновление")
    func refreshAsksForNextWhenServerDown() async throws {
        let harness = try QueueHarness(transport: FakeTransport([.failure(.cannotConnectToHost)]))
        let queue = harness.makeQueue()
        try await queue.add("кофе 25к")
        let scheduler = FakeRefreshScheduler()

        await makeBackground(harness, queue: queue, scheduler: scheduler).run()

        #expect(try harness.store.load().captures.map(\.state) == [.pending])
        #expect(scheduler.calls == [.submit("kapelka.send-queue", harness.clock.now.addingTimeInterval(15 * 60))])
    }

    @Test("время фона вышло — отправка прерывается, запись ждёт")
    func expirationStopsSending() async throws {
        let harness = try QueueHarness(transport: FakeTransport(latency: .seconds(10)))
        let queue = harness.makeQueue()
        try await queue.add("кофе 25к")
        let background = makeBackground(harness, queue: queue, scheduler: FakeRefreshScheduler())

        let refresh = Task { await background.run() }
        #expect(await eventually { await harness.transport.requests.count == 1 })
        let started = ContinuousClock.now
        refresh.cancel()
        await refresh.value

        #expect(ContinuousClock.now - started < .seconds(2))
        #expect(try harness.store.load().captures.map(\.state) == [.pending])
    }
}
