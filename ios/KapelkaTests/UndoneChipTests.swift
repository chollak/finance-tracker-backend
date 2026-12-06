import Foundation
import Testing
@testable import Kapelka

/// A quick chip taken back (#655, `Capture.undone`) after the review of #678 (#679): «Отменить» while the queue reads the
/// copy's owner, a chip that never goes, and its deletion across «Выйти» or an answer with no session.
@Suite("Отменённый чип: порядок, предел запусков, выход из аккаунта (#679)")
struct UndoneChipTests {
    private static let coffee = ReadyRecord(
        amountMinor: 2_500_000, currency: "UZS", type: .expense, categoryId: CopyFixtures.cafe, note: "Кофе",
        accountId: CopyFixtures.card, categoryName: "Кафе"
    )

    /// The coffee answer on the copy's own account, so the copy takes the record in.
    private static let reply = CaptureReplyBodies.coffee.replacingOccurrences(
        of: "26da76bc-f575-46c8-74d7-8ffd3e562694", with: CopyFixtures.card
    )

    /// How many times the queue asked for the copy's owner.
    private final class Asked: @unchecked Sendable {
        private let lock = NSLock()
        private var asked = 0

        var count: Int { lock.withLock { asked } }

        func record() {
            lock.withLock { asked += 1 }
        }
    }

    // MARK: The order «owner, then not sending» (#674)

    @Test("«Отменить», пока очередь читает хозяина копии: чип ещё в пути — после ответа одно удаление")
    func undoWhileOwnerRead() async throws {
        let harness = try QueueHarness(transport: FakeTransport([.http(200, body: Self.reply)]))
        let ownerRead = Gate()
        let asked = Asked()
        let queue = harness.makeQueue(hooks: QueueCopyHooks(owner: {
            asked.record()
            try? await ownerRead.wait()
            return CopyFixtures.owner
        }))
        let capture = try await queue.addRecord(Self.coffee)

        async let sending: Void = queue.flush()
        #expect(await eventually { asked.count == 1 })
        // The answer is in, the owner not read yet: the chip still counts as sending, so it is not simply dropped —
        // dropped, its answer would find nothing and the record would stay on the server
        #expect(try await queue.takeBack(capture.clientId) == .afterSending)
        ownerRead.open()
        await sending

        let state = await queue.state()
        #expect(state.captures.map(\.state) == [.sent])
        #expect(state.operations.map(\.recordId) == [CaptureReplyBodies.coffeeId])
        #expect(state.operations.map(\.action) == [.delete])
    }

    // MARK: A chip that does not go

    private static func stuckUndone(_ harness: QueueHarness) throws -> Capture {
        var capture = Capture(
            clientId: UUID(), text: coffee.line, capturedAt: harness.clock.now, timeZoneIdentifier: "Asia/Tashkent",
            record: coffee
        )
        capture.state = .stuck
        capture.undone = true
        capture.internalErrors = CaptureQueue.internalErrorLimit
        capture.mayBeOnServer = true
        var state = QueueState()
        state.captures = [capture]
        try harness.store.save(state)
        return capture
    }

    @Test("отменённый «не уходит» оживает не больше трёх запусков, потом забывается — и на диске тоже")
    func revivalsLimited() async throws {
        let harness = try QueueHarness()
        _ = try Self.stuckUndone(harness)

        for launch in 1...CaptureQueue.undoneRevivalLimit {
            let revived = try #require(await harness.makeQueue().state().captures.first)
            #expect(revived.state == .pending)
            #expect(revived.internalErrors == 0)
            #expect(revived.revivals == launch)
            // Written at launch: a kill before any answer does not give the launch back
            var onDisk = try harness.store.load()
            #expect(onDisk.captures.map(\.revivals) == [launch])
            // It did not go this launch either
            onDisk.captures[0].state = .stuck
            onDisk.captures[0].internalErrors = CaptureQueue.internalErrorLimit
            try harness.store.save(onDisk)
        }

        #expect(await harness.makeQueue().state().captures.isEmpty)
        #expect(try harness.store.load().captures.isEmpty)
    }

    @Test("предел — только у отменённых: свой «не уходит» ждёт «Отправить ещё раз», как прежде")
    func ownStuckUntouched() async throws {
        let harness = try QueueHarness()
        _ = try Self.stuckUndone(harness)
        var state = try harness.store.load()
        state.captures[0].undone = false
        try harness.store.save(state)

        let kept = try #require(await harness.makeQueue().state().captures.first)
        #expect(kept.state == .stuck)
        #expect(kept.revivals == 0)
    }

    // MARK: «Выйти» and no session

    /// A chip that timed out and was taken back: it goes once more, and its answer's records are deleted.
    private static func undone(_ harness: OfflineHarness) async throws -> Capture {
        try await harness.seeded()
        let capture = try await harness.queue.addRecord(coffee)
        await harness.queue.flush()
        try await harness.copy.unwrite(capture.clientId)
        #expect(await harness.queue.state().captures.map(\.undone) == [true])
        return capture
    }

    @Test("удаление отменённого чипа переживает «Выйти» и уходит после входа; правки сессии уходят с выходом")
    func deletionOutlivesSignOut() async throws {
        let harness = try OfflineHarness(
            phrases: [.failure(.timedOut), .http(200, body: Self.reply)],
            edits: [.failure(.notConnectedToInternet)]
        )
        _ = try await Self.undone(harness)
        try await harness.copy.edit("rec-1", [.description: .string("латте")])
        await harness.queue.flush()
        #expect(await harness.queue.state().operations.count == 2)

        harness.settings.signIn(nil, account: nil)
        await harness.copy.signedOut()

        let kept = await harness.queue.state().operations
        #expect(kept.map(\.recordId) == [CaptureReplyBodies.coffeeId])
        #expect(kept.map(\.undoesChip) == [true])

        await harness.edits.script([OperationReply.deleted])
        harness.settings.signIn(TestSettings.session, account: CopyFixtures.owner)
        await harness.copy.signedIn(as: CopyFixtures.owner)
        await harness.copy.afterSignIn()

        #expect(await harness.queue.state().operations.isEmpty)
        #expect(await harness.sentRoutes().last == "DELETE /api/transactions/\(CaptureReplyBodies.coffeeId)")
    }

    @Test("ответ на отменённый чип пришёл без сессии: удаление ждёт хозяина копии и уходит после входа")
    func answerWithoutSession() async throws {
        let harness = try OfflineHarness(
            phrases: [.failure(.timedOut), .http(200, body: Self.reply)],
            edits: [OperationReply.deleted]
        )
        let capture = try await Self.undone(harness)
        harness.settings.signIn(nil, account: nil)
        await harness.copy.signedOut()

        await harness.queue.flush()

        let answered = try #require(await harness.queue.state().captures.first)
        #expect(answered.clientId == capture.clientId)
        #expect(answered.state == .sent)
        #expect(answered.owedDeletions == [CaptureReplyBodies.coffeeId])
        #expect(await harness.queue.state().operations.isEmpty)
        #expect(await harness.queue.owesDeletions())

        harness.settings.signIn(TestSettings.session, account: CopyFixtures.owner)
        await harness.copy.signedIn(as: CopyFixtures.owner)
        await harness.copy.afterSignIn()

        #expect(await harness.queue.owesDeletions() == false)
        #expect(await harness.queue.state().operations.isEmpty)
        #expect(await harness.sentRoutes() == ["DELETE /api/transactions/\(CaptureReplyBodies.coffeeId)"])
    }

    @Test("удаление отменённого чипа после входа другим аккаунтом: отказ сервера — строка в журнале, не заметка в «Записях»")
    func refusedAfterOtherSignIn() async throws {
        let harness = try OfflineHarness(
            phrases: [.failure(.timedOut), .http(200, body: Self.reply)],
            edits: [OperationReply.otherAccountsRecord]
        )
        _ = try await Self.undone(harness)
        harness.settings.signIn(nil, account: nil)
        await harness.copy.signedOut()
        await harness.queue.flush()
        #expect(await harness.queue.owesDeletions())

        harness.settings.signIn(TestSettings.session, account: CopyFixtures.otherOwner)
        await harness.copy.signedIn(as: CopyFixtures.otherOwner)
        await harness.copy.afterSignIn()

        #expect(await harness.sentRoutes().last == "DELETE /api/transactions/\(CaptureReplyBodies.coffeeId)")
        let state = await harness.queue.state()
        #expect(state.operations.isEmpty)
        #expect(state.notes.isEmpty)
    }

    @Test("файл очереди старой сборки — без revivals, owedDeletions, undoesChip — читается, операции не теряются")
    func oldBuildFileReads() async throws {
        let harness = try QueueHarness()
        let capture = Capture(
            clientId: UUID(), text: Self.coffee.line, capturedAt: harness.clock.now, timeZoneIdentifier: "Asia/Tashkent",
            record: Self.coffee
        )
        var state = QueueState()
        state.captures = [capture]
        state.operations = [
            RecordOperation(id: UUID(), recordId: "rec-1", owner: CopyFixtures.owner, action: .delete, queuedAt: harness.clock.now)
        ]
        try harness.store.save(state)
        // The file as a build before #679 wrote it: none of the three keys
        let written = try Data(contentsOf: harness.store.fileURL)
        var root = try #require(try JSONSerialization.jsonObject(with: written) as? [String: Any])
        let captures = try #require(root["captures"] as? [[String: Any]])
        let operations = try #require(root["operations"] as? [[String: Any]])
        #expect(captures.allSatisfy { $0["revivals"] != nil && $0["owedDeletions"] != nil })
        #expect(operations.allSatisfy { $0["undoesChip"] != nil })
        root["captures"] = captures.map { $0.filter { $0.key != "revivals" && $0.key != "owedDeletions" } }
        root["operations"] = operations.map { $0.filter { $0.key != "undoesChip" } }
        try JSONSerialization.data(withJSONObject: root).write(to: harness.store.fileURL)

        let read = await harness.makeQueue().state()
        #expect(read.captures.map(\.clientId) == [capture.clientId])
        #expect(read.captures.map(\.revivals) == [0])
        #expect(read.captures.map(\.owedDeletions) == [[]])
        #expect(read.operations.map(\.recordId) == ["rec-1"])
        #expect(read.operations.map(\.undoesChip) == [false])
    }

    @Test("чип, который ещё должен удаление, не вычищается с отправленными сверх 50")
    func owedNotTrimmed() async throws {
        let harness = try QueueHarness(transport: FakeTransport([.http(200, body: CaptureReplyBodies.coffee)]))
        var owing = Capture(
            clientId: UUID(), text: Self.coffee.line, capturedAt: harness.clock.now, timeZoneIdentifier: "Asia/Tashkent",
            record: Self.coffee
        )
        owing.state = .sent
        owing.undone = true
        owing.owedDeletions = [CaptureReplyBodies.coffeeId]
        var state = QueueState()
        state.captures = [owing] + (0..<CaptureQueue.keptFinished).map { index in
            var sent = Capture(
                clientId: UUID(), text: "кофе \(index)", capturedAt: harness.clock.now, timeZoneIdentifier: "Asia/Tashkent"
            )
            sent.state = .sent
            return sent
        }
        try harness.store.save(state)
        let queue = harness.makeQueue()

        _ = try await queue.add("такси 30к")
        await queue.flush()

        let captures = await queue.state().captures
        #expect(captures.contains { $0.clientId == owing.clientId })
        #expect(captures.count == CaptureQueue.keptFinished + 1)
    }
}
