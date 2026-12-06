import Foundation
import os

/// The phone's queue of phrases (FT-161, «Как устроено»). A record is written to disk before anything is sent and
/// leaves the pending ones only on the server's answer or when deleted while it waits. One sending run at a time, one record at a
/// time, oldest first, so two triggers at once cannot send a record twice; a record interrupted mid-request goes again
/// with the same `clientId`, which the server answers without writing a second one (FT-106).
actor CaptureQueue {
    /// Sent and refused records kept for the list on the main screen (FT-178). Pending ones are never dropped.
    static let keptFinished = 50
    /// Kapelka's own `500 INTERNAL_ERROR` answers to one record, running, after which it is «Не уходит» (#610).
    static let internalErrorLimit = 5
    /// Launches that give a taken-back chip that does not go its tries anew (#679); after them it is dropped, with a
    /// line in the log: nobody sees it to send it again or take it off.
    static let undoneRevivalLimit = 3

    private static let logger = Logger(subsystem: "kapelka", category: "queue")

    nonisolated let updates: AsyncStream<QueueState>

    private let store: CaptureFileStore
    private let sender: any CaptureSending
    /// The edits, deletions and «Вернуть» made over the copy, with the session (#481).
    private let operations: any OperationSending
    private let hooks: QueueCopyHooks
    private let now: @Sendable () -> Date
    private let timeZone: @Sendable () -> TimeZone
    private let waitForRetry: @Sendable (TimeInterval) async throws -> Void
    /// What each pass did (`QueueEvents.between`), when it did anything: the one entry of `AppServices` (FT-251).
    private let onPass: @Sendable ([QueueEvent]) async -> Void
    /// A call of `flush()` joined the run that was going — each time it does: a call whose run was stopped joins the
    /// one started again too. A seam for the tests (#340), which wait for it instead of a sleep; the app passes nothing.
    private let joined: @Sendable () -> Void
    private let continuation: AsyncStream<QueueState>.Continuation
    private var current: QueueState
    /// The state the last report on a pass was read up to (FT-251): the next report says what changed since — a
    /// phrase added meanwhile that no pass reached, too (the old one did not go, a 429 pause, a refused token). At
    /// first the file as read: what was in it before the launch is no news.
    private var reported: QueueState
    /// `false` while the file could not be opened: then nothing is written over it (`QueueError.unavailable`).
    private var isLoaded: Bool
    /// Bumped on every settings change, so a 401 to a request sent with the old token does not stop the queue.
    private var settingsGeneration = 0
    /// The sending run: passes over the pending records until no trigger is left. `true` when `cancelSending()`
    /// stopped it.
    private var sending: Task<Bool, Never>?
    /// A trigger came while a run was going — a new network path, a new phrase. The pass may already be failing on
    /// the old path, so one more pass follows it.
    private var passRequested = false
    /// Sends again when a 429 pause is over, while the app runs.
    private var retryTimer: Task<Void, Never>?

    /// The queue's clock: a 429 pause is over by it, not by the phone's (`QueueStatus.asksToWait`).
    nonisolated func time() -> Date { now() }

    init(
        store: CaptureFileStore,
        sender: any CaptureSending,
        now: @escaping @Sendable () -> Date = { Date() },
        timeZone: @escaping @Sendable () -> TimeZone = { .current },
        waitForRetry: @escaping @Sendable (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) },
        onPass: @escaping @Sendable ([QueueEvent]) async -> Void = { _ in },
        operations: any OperationSending = NoOperations(),
        hooks: QueueCopyHooks = QueueCopyHooks(),
        joined: @escaping @Sendable () -> Void = {}
    ) {
        self.store = store
        self.sender = sender
        self.operations = operations
        self.hooks = hooks
        self.now = now
        self.timeZone = timeZone
        self.waitForRetry = waitForRetry
        self.onPass = onPass
        self.joined = joined
        let loaded = try? Self.load(store)
        current = loaded ?? QueueState()
        reported = current
        isLoaded = loaded != nil
        let (stream, continuation) = AsyncStream.makeStream(of: QueueState.self, bufferingPolicy: .bufferingNewest(1))
        updates = stream
        self.continuation = continuation
        if let loaded {
            continuation.yield(loaded)
        }
    }

    func state() -> QueueState {
        _ = loadIfNeeded()
        return current
    }

    /// Writes the phrase to disk. Throws when the phrase is empty or too long, or the disk write failed — then the
    /// record does not exist and the screen must say so.
    @discardableResult
    func add(_ text: String) throws -> Capture {
        guard loadIfNeeded() else { throw QueueError.unavailable }
        let capture = Capture(
            clientId: UUID(),
            text: try CaptureText.validated(text),
            capturedAt: now(),
            timeZoneIdentifier: timeZone().identifier
        )
        var next = current
        next.captures.append(capture)
        try store.save(next)
        publish(next)
        return capture
    }

    /// Writes a payment from the Wallet automation to disk (FT-179). One that cannot be sent — another currency, no
    /// amount or one in a form not understood — is written all the same, already refused: the list shows it with the
    /// reason and nothing sends it.
    @discardableResult
    func addPayment(_ input: PaymentInput) throws -> Capture {
        guard loadIfNeeded() else { throw QueueError.unavailable }
        let (payment, problem) = Payment.from(input)
        var capture = Capture(
            clientId: UUID(),
            text: "",
            capturedAt: now(),
            timeZoneIdentifier: timeZone().identifier,
            payment: payment
        )
        if let problem {
            capture.state = .rejected
            capture.rejection = problem
        }
        var next = current
        next.captures.append(capture)
        next = Self.trimmed(next)
        try store.save(next)
        publish(next)
        return capture
    }

    /// Writes a ready record to disk (#655): a quick chip. It waits and goes like a phrase, with its own route.
    @discardableResult
    func addRecord(_ record: ReadyRecord) throws -> Capture {
        guard loadIfNeeded() else { throw QueueError.unavailable }
        let capture = Capture(
            clientId: UUID(),
            text: record.line,
            capturedAt: now(),
            timeZoneIdentifier: timeZone().identifier,
            record: record
        )
        var next = current
        next.captures.append(capture)
        next = Self.trimmed(next)
        try store.save(next)
        publish(next)
        return capture
    }

    /// What became of a ready record taken back (#655, `takeBack`).
    enum TakenBack: Equatable {
        /// It never left the phone: out of the queue, nothing was written.
        case removed
        /// It may be on the server: it goes once more and what the answer names is deleted then (`Capture.undone`).
        case afterSending
        /// Written: these records of its answer are to be deleted.
        case written([String])
        /// Refused, or not in the queue any more: nothing to take back.
        case nothing
    }

    /// «Отменить» of a quick chip and the swipe on its waiting row (#655). One that may be on the server — a timeout,
    /// a 5xx, the connection lost on the way, or its request out right now — is not just dropped: the server may hold
    /// it, and the next synchronisation would bring back what the person saw taken back. It goes once more instead,
    /// with the same `clientId`, and its answer's records are deleted (`QueueCopyHooks.captured`). «Не уходит» gets
    /// that one more go too.
    func takeBack(_ clientId: UUID) throws -> TakenBack {
        guard loadIfNeeded() else { throw QueueError.unavailable }
        guard let index = current.captures.firstIndex(where: { $0.clientId == clientId && $0.record != nil }) else {
            return .nothing
        }
        let capture = current.captures[index]
        switch capture.state {
        case .sent:
            return .written(capture.reply?.liveRecords.map(\.id) ?? [])
        case .rejected:
            return .nothing
        case .pending, .stuck:
            guard capture.mayBeOnServer || current.sendingId == clientId else {
                _ = try remove(clientId)
                return .removed
            }
            var next = current
            next.captures[index].undone = true
            if capture.state == .stuck {
                next.captures[index].state = .pending
                next.captures[index].internalErrors = 0
            }
            try store.save(next)
            publish(next)
            return .afterSending
        }
    }

    /// Deletes a waiting record, so it is never sent: the record as it left, with whether the server may have written
    /// it already (FT-256); `nil` when it does not wait any more. One whose request is out right now is not deleted: a
    /// timeout or a lost connection does not say whether the server wrote it, and the phone must not hide a record that
    /// may exist. «Убрать» of one that does not go (#610) is this too.
    func remove(_ clientId: UUID) throws -> Capture? {
        guard loadIfNeeded() else { throw QueueError.unavailable }
        guard
            current.sendingId != clientId,
            let index = current.captures.firstIndex(where: {
                $0.clientId == clientId && ($0.state == .pending || $0.state == .stuck)
            })
        else { return nil }
        var next = current
        let removed = next.captures.remove(at: index)
        // Nothing waits any more: why it waited is no reason for the next phrase (review of PR #171)
        if !next.captures.contains(where: { $0.state == .pending }) {
            next.wait = nil
        }
        try store.save(next)
        publish(next)
        return removed
    }

    /// «Отправить ещё раз» (#610): a record that does not go waits again, its count from zero, in its old place — the
    /// oldest goes first. `false` for any other record. The caller sends the queue.
    func retry(_ clientId: UUID) throws -> Bool {
        guard loadIfNeeded() else { throw QueueError.unavailable }
        guard let index = current.captures.firstIndex(where: { $0.clientId == clientId && $0.state == .stuck }) else {
            return false
        }
        var next = current
        next.captures[index].state = .pending
        next.captures[index].internalErrors = 0
        try store.save(next)
        publish(next)
        return true
    }

    /// «Убрать» (FT-220): takes a record the server refused or found no operation in off the phone. Neither wrote
    /// anything on the server, so nothing is lost. `false` for any other record: a waiting one may still go, a written
    /// one is in «Записи».
    func dismiss(_ clientId: UUID) throws -> Bool {
        guard loadIfNeeded() else { throw QueueError.unavailable }
        guard let index = current.captures.firstIndex(where: { $0.clientId == clientId && Self.wroteNothing($0) }) else {
            return false
        }
        var next = current
        next.captures.remove(at: index)
        try store.save(next)
        publish(next)
        return true
    }

    /// A bank's receipt gives the amount Wallet did not (#629): the payment «Не отправлено · Wallet передал сумму 0»
    /// waits again with it, in сум, in its old place and with its `clientId` — one payment, sent as any. `nil` for
    /// any other record (`ReceiptPayments.isZero`). The caller sends the queue.
    func fillAmount(_ clientId: UUID, amountMinor: Int) throws -> Capture? {
        guard loadIfNeeded() else { throw QueueError.unavailable }
        guard amountMinor > 0,
              let index = current.captures.firstIndex(where: { $0.clientId == clientId && ReceiptPayments.isZero($0) }),
              let old = current.captures[index].payment
        else { return nil }
        let contract = "\(amountMinor / 100).\(String(format: "%02d", amountMinor % 100))"
        let payment = Payment(
            walletAmount: WalletAmount.text(number: Double(amountMinor) / 100, code: "UZS"),
            amount: contract,
            currency: "UZS",
            merchant: old.merchant,
            card: old.card
        )
        let previous = current.captures[index]
        let filled = Capture(
            clientId: previous.clientId,
            text: previous.text,
            capturedAt: previous.capturedAt,
            timeZoneIdentifier: previous.timeZoneIdentifier,
            payment: payment
        )
        var next = current
        next.captures[index] = filled
        try store.save(next)
        publish(next)
        return filled
    }

    /// Puts an edit, a deletion or «Вернуть» of a record of the copy in the queue (раздел 3). One right after another of
    /// the same record, neither sent, becomes one: two edits merge, and an edit that puts back what the first saw, or a
    /// deletion and «Вернуть», take each other off. `false` — nothing waits for the record now.
    @discardableResult
    func addOperation(_ operation: RecordOperation) throws -> Bool {
        guard loadIfNeeded() else { throw QueueError.unavailable }
        var next = current
        next.operations = OperationMerge.adding(operation, to: next.operations, sending: next.sendingOperationId)
        try store.save(next)
        publish(next)
        return next.operations.contains { $0.recordId == operation.recordId }
    }

    /// «Выйти» or another account (раздел 1): the session's operations of the copy go with it — all of them, or those
    /// not made over `owner`'s copy — and every note: a note does not say whose records it is about, and a conflict's
    /// holds the server's values. Phrases and payments stay: they go with the token.
    /// The deletions of chips taken back stay (#679): their records were written with the token and would come back.
    func dropSessionOperations(keeping owner: String? = nil) {
        guard loadIfNeeded() else { return }
        var next = current
        next.operations.removeAll { !$0.undoesChip && (owner == nil || $0.owner != owner) }
        next.notes = []
        guard next != current else { return }
        persist(next)
    }

    /// The note closed in «Записи», or its edit asked for again (#483).
    func dismissNote(_ id: UUID) {
        guard loadIfNeeded() else { return }
        var next = current
        next.notes.removeAll { $0.id == id }
        guard next != current else { return }
        persist(next)
    }

    private static func wroteNothing(_ capture: Capture) -> Bool {
        capture.state == .rejected || (capture.state == .sent && capture.reply?.status == .noTransaction)
    }

    /// Sends the pending records. A call while a run is going joins it and returns when the run is over — its trigger
    /// served by one more pass. A run stopped by `cancelSending()` is started again by every waiting call that is not
    /// cancelled itself, so a stop meant for the background refresh does not cost the open app its send. A caller
    /// already cancelled (a background refresh out of time) starts nothing.
    func flush() async {
        while !Task.isCancelled {
            let run: Task<Bool, Never>
            if let sending {
                passRequested = true
                run = sending
                joined()
            } else {
                guard loadIfNeeded() else { return }
                run = Task { await sendWhileRequested() }
                sending = run
            }
            guard await run.value else { return }
        }
    }

    /// Stops the running pass, for a background refresh that is out of time: it cancels its own call first, then this.
    /// The record in flight stays pending; callers that still wait start the run again.
    func cancelSending() {
        sending?.cancel()
    }

    /// The address or the token changed: try again after a refused token. Why the last attempt failed says nothing
    /// about the new address (FT-252).
    func settingsChanged() {
        settingsGeneration += 1
        guard loadIfNeeded(), current.tokenRefused || current.wait != nil else { return }
        var next = current
        next.tokenRefused = false
        next.wait = nil
        persist(next)
    }

    /// `true` when stopped by `cancelSending()`.
    private func sendWhileRequested() async -> Bool {
        repeat {
            passRequested = false
            await sendPending()
        } while passRequested && !Task.isCancelled
        // On the actor right after the last check for triggers, so a later call starts a new run
        sending = nil
        scheduleRetry()
        return Task.isCancelled
    }

    /// One pass, and one report on it however many records it sent: what changed since the last report. The report
    /// is awaited: a background refresh or a command ends only after the notices of what it sent (FT-253). The pass
    /// may already be cancelled by then — the records it wrote are news all the same.
    private func sendPending() async {
        let finishedOperations = await sendEach()
        let events = QueueEvents.between(reported, current)
        // Before the wait: a phrase added meanwhile goes into the next report
        reported = current
        if !events.isEmpty {
            await onPass(events)
        }
        // Once the operations are all gone, not after each: 30 edits make one synchronisation (раздел 2)
        if finishedOperations > 0, current.operations.isEmpty {
            await hooks.operationsDrained()
        }
    }

    /// The pass: oldest first, phrases and operations alike. A session the server ended stops only the operations of the
    /// session; the phrases after them go on (раздел 3). The number of operations it took off the queue.
    private func sendEach() async -> Int {
        await queueOwedDeletions()
        // The server answered in this pass: the PC is up, and a request cut short later ran out of time (#219)
        var answered = false
        var sessionWaits = false
        var finished = 0
        passing: while !Task.isCancelled, let item = nextToSend(sessionWaits: sessionWaits) {
            switch item {
            case let .capture(capture):
                let generation = settingsGeneration
                markSending(capture.clientId)
                let outcome = await sender.send(capture)
                // Read while the chip still counts as sending: «Отменить» meanwhile marks it undone, not removed (#674)
                let owner = Self.mayDelete(capture, outcome) ? await hooks.owner() : nil
                markSending(nil)
                // Cut short by `cancelSending()`: not the server's answer, so not an attempt
                if Task.isCancelled, case let .retryLater(_, wait, mayBeOnServer) = outcome {
                    cutShort(capture.clientId, wait: answered ? nil : wait, mayBeOnServer: mayBeOnServer)
                    break passing
                }
                answered = answered || Self.isAnswer(outcome)
                // Refused with the settings of before: the next round goes with the new ones
                if outcome == .tokenRefused, generation != settingsGeneration { continue }
                let goOn = apply(outcome, to: capture.clientId, owner: owner)
                if case let .sent(reply) = outcome {
                    let sent = current.captures.first { $0.clientId == capture.clientId } ?? capture
                    await hooks.captured(sent, reply)
                }
                guard goOn else { break passing }
            case let .operation(operation):
                markSendingOperation(operation.id)
                let outcome = await operations.send(operation)
                // The copy takes the answer before the operation leaves the queue: the screen never shows the old value
                if case .done = outcome {
                    await hooks.operationDone(operation, outcome)
                }
                markSendingOperation(nil)
                if Task.isCancelled, case .retryLater = outcome { break passing }
                switch apply(outcome, to: operation) {
                case .goOn:
                    answered = true
                    finished += 1
                case .sessionWaits:
                    sessionWaits = true
                case .stop:
                    break passing
                }
            }
        }
        return finished
    }

    /// The server's own answer that lets the pass go on: written, refused (400), a token refused with the settings of
    /// before. A `retryLater` — a 5xx or a 429 among them — stops the pass, so nothing in it is cut short after one.
    private static func isAnswer(_ outcome: SendOutcome) -> Bool {
        switch outcome {
        // A 500 of Kapelka: the PC is up. Below the limit the pass stops on it all the same (`apply`)
        case .sent, .rejected, .tokenRefused, .internalError: true
        case .retryLater, .notConfigured: false
        }
    }

    /// A request cut short still tells something (FT-256): it may have been written, and the PC had not answered by
    /// then — the payment's «уйдёт позже» says «сервер не ответил». `wait` is `nil` when the server answered earlier
    /// in the pass: the time ran out on a long queue, not on a silent PC, and the reason stays as it is — none: a
    /// record written or refused cleared it, a token refused with the settings of before was cleared by the new
    /// settings (#219).
    private func cutShort(_ clientId: UUID, wait: QueueWait?, mayBeOnServer: Bool) {
        guard let index = current.captures.firstIndex(where: { $0.clientId == clientId }) else { return }
        var next = current
        next.captures[index].mayBeOnServer = next.captures[index].mayBeOnServer || mayBeOnServer
        if let wait {
            next.wait = wait
        }
        persist(next)
    }

    private func markSending(_ clientId: UUID?) {
        var next = current
        next.sendingId = clientId
        publish(next)
    }

    /// After 429 the queue waits for `notBefore`. The app open, it sends then by itself, without a new trigger.
    private func scheduleRetry() {
        retryTimer?.cancel()
        retryTimer = nil
        guard
            let notBefore = current.notBefore, !current.tokenRefused,
            current.captures.contains(where: { $0.state == .pending }) || !current.operations.isEmpty
        else { return }
        let delay = notBefore.timeIntervalSince(now())
        guard delay > 0 else { return }
        retryTimer = Task { [waitForRetry] in
            do {
                try await waitForRetry(delay)
            } catch {
                return
            }
            // Replaced while waking up: the newer timer is the one to keep
            guard !Task.isCancelled else { return }
            await retryDue()
        }
    }

    private func retryDue() async {
        retryTimer = nil
        await flush()
    }

    /// Reads the file once it can be opened. Until then the queue neither takes records nor sends.
    private func loadIfNeeded() -> Bool {
        guard !isLoaded else { return true }
        do {
            let loaded = try Self.load(store)
            isLoaded = true
            reported = loaded
            publish(loaded)
            return true
        } catch {
            Self.logger.error("Queue file not readable yet: \(error.localizedDescription, privacy: .public)")
            return false
        }
    }

    private enum Item {
        case capture(Capture)
        case operation(RecordOperation)
    }

    /// A refused token stops the whole queue — the operations too: the queue is one (раздел 3).
    private func nextToSend(sessionWaits: Bool) -> Item? {
        guard !current.tokenRefused else { return nil }
        if let notBefore = current.notBefore, notBefore > now() { return nil }
        let capture = current.captures.first { $0.state == .pending }
        let operation = sessionWaits ? nil : current.operations.first
        switch (capture, operation) {
        case let (capture?, operation?):
            return operation.queuedAt < capture.capturedAt ? .operation(operation) : .capture(capture)
        case let (capture?, nil):
            return .capture(capture)
        case let (nil, operation?):
            return .operation(operation)
        case (nil, nil):
            return nil
        }
    }

    private enum OperationStep {
        case goOn
        case sessionWaits
        case stop
    }

    /// Records what came of an operation (раздел 3, «Ответы операций сессии»).
    private func apply(_ outcome: OperationOutcome, to operation: RecordOperation) -> OperationStep {
        guard let index = current.operations.firstIndex(where: { $0.id == operation.id }) else { return .goOn }
        var next = current
        let step: OperationStep
        switch outcome {
        case .notConfigured:
            return .stop
        case .waitForSession:
            return .sessionWaits
        case let .done(_, conflicts):
            next.operations.remove(at: index)
            if !conflicts.isEmpty {
                next.notes = noted(next.notes, operation, .conflict(conflicts))
            }
            next.notBefore = nil
            next.wait = nil
            step = .goOn
        case let .rejected(reason):
            next.operations.remove(at: index)
            if operation.undoesChip {
                // Nobody asked for it in «Записи»: a note there could neither be shown nor acted on — a 403 after
                // a sign-in with another account among them (#686)
                Self.logger.error("Taken-back chip's deletion refused by the server")
            } else {
                next.notes = noted(next.notes, operation, .rejected(reason))
            }
            next.notBefore = nil
            next.wait = nil
            step = .goOn
        case .notOwner:
            // Made over another account's copy that was not erased in time: it is never sent (раздел 1)
            if operation.undoesChip {
                Self.logger.error("Taken-back chip's deletion dropped: another account signed in")
            }
            next.operations.remove(at: index)
            step = .goOn
        case let .retryLater(after, wait):
            next.operations[index].attempts += 1
            next.notBefore = after.map { now().addingTimeInterval($0) }
            next.wait = wait
            step = .stop
        }
        persist(next)
        return step
    }

    private func noted(_ notes: [OperationNote], _ operation: RecordOperation, _ kind: OperationNote.Kind) -> [OperationNote] {
        let note = OperationNote(id: operation.id, recordId: operation.recordId, kind: kind, at: now(), action: operation.action)
        return Array((notes + [note]).suffix(Self.keptFinished))
    }

    private func markSendingOperation(_ id: UUID?) {
        var next = current
        next.sendingOperationId = id
        publish(next)
    }

    /// Only a ready record's answer may need deletions (#655): only then is the copy's owner read.
    private static func mayDelete(_ capture: Capture, _ outcome: SendOutcome) -> Bool {
        guard capture.record != nil, case .sent = outcome else { return false }
        return true
    }

    /// A ready record taken back while the server may have written it (#655, `Capture.undone`): its answer's records
    /// are deleted, as a swipe deletes them. They go into the same state as the answer, so one write of the file holds
    /// both and no moment between them can lose the deletion (#674). Without a copy's owner there is no session to
    /// delete with: the chip keeps them owed until there is one (#679).
    private func deletingUndone(
        _ capture: Capture, _ reply: CaptureReply, owner: String?, in state: QueueState
    ) -> QueueState {
        guard capture.undone,
              let index = state.captures.firstIndex(where: { $0.clientId == capture.clientId }) else { return state }
        let ids = reply.liveRecords.map(\.id)
        guard let owner else {
            Self.logger.info("Taken-back chip written with no copy's owner: its deletion waits for one")
            var next = state
            next.captures[index].owedDeletions = ids
            return next
        }
        return deleting(ids, owner: owner, in: state)
    }

    /// The deletions of a chip taken back, into the queue with the session of `owner`.
    private func deleting(_ ids: [String], owner: String, in state: QueueState) -> QueueState {
        var next = state
        for id in ids {
            let deletion = RecordOperation(
                id: UUID(), recordId: id, owner: owner, action: .delete, queuedAt: now(), undoesChip: true
            )
            next.operations = OperationMerge.adding(deletion, to: next.operations, sending: next.sendingOperationId)
        }
        return next
    }

    /// The deletions a taken-back chip owes (#679, `Capture.owedDeletions`) go into the queue once the copy has an
    /// owner: at the start of each pass. After a sign-in the first synchronisation gives the copy its owner, and
    /// `OfflineCopy.afterSignIn` sends the queue again then.
    private func queueOwedDeletions() async {
        guard owesDeletions() else { return }
        guard let owner = await hooks.owner() else { return }
        // Read again after the wait: the state may have changed meanwhile
        var next = current
        for index in next.captures.indices where !next.captures[index].owedDeletions.isEmpty {
            next = deleting(next.captures[index].owedDeletions, owner: owner, in: next)
            next.captures[index].owedDeletions = []
        }
        guard next != current else { return }
        persist(next)
    }

    /// A chip taken back still owes the deletion of its records (#679): for `OfflineCopy.afterSignIn`.
    func owesDeletions() -> Bool {
        current.captures.contains { !$0.owedDeletions.isEmpty }
    }

    /// Records the outcome; `true` when the pass may go on with the next record.
    private func apply(_ outcome: SendOutcome, to clientId: UUID, owner: String? = nil) -> Bool {
        guard let index = current.captures.firstIndex(where: { $0.clientId == clientId }) else { return true }
        var next = current
        var capture = next.captures[index]
        let goOn: Bool
        switch outcome {
        case .notConfigured:
            // Nothing was sent: no attempt, nothing to save
            return false
        case let .sent(reply):
            capture.attempts += 1
            capture.state = .sent
            capture.reply = reply
            next.notBefore = nil
            next.wait = nil
            goOn = true
        case let .rejected(message):
            capture.attempts += 1
            capture.state = .rejected
            capture.rejection = message
            // The server answered: it is reachable, and a 429 pause from before is over — a request goes only after
            // it, so `PaymentNotice` must not read «просит подождать» from it (#219)
            next.notBefore = nil
            next.wait = nil
            goOn = true
        case let .retryLater(after, wait, mayBeOnServer):
            capture.attempts += 1
            // Once it may be on the server, a later try without a network does not take that back
            capture.mayBeOnServer = capture.mayBeOnServer || mayBeOnServer
            next.notBefore = after.map { now().addingTimeInterval($0) }
            next.wait = wait
            goOn = false
        case .internalError:
            capture.attempts += 1
            capture.internalErrors += 1
            // The server may fail after the write; the same `clientId` makes the next try safe
            capture.mayBeOnServer = true
            next.notBefore = nil
            if capture.internalErrors >= Self.internalErrorLimit {
                // «Не уходит»: the records after it go on in this pass. The server answered, so no reason to keep
                capture.state = .stuck
                next.wait = nil
                goOn = true
            } else {
                next.wait = .noAnswer
                goOn = false
            }
        case .tokenRefused:
            capture.attempts += 1
            next.tokenRefused = true
            // The server answered: the token is the reason now
            next.wait = nil
            goOn = false
        }
        next.captures[index] = capture
        if case let .sent(reply) = outcome {
            next = deletingUndone(capture, reply, owner: owner, in: next)
        }
        // A failed write leaves the file as before the answer: after a restart the chip goes again with its
        // `clientId`, and the repeated answer brings its deletions again
        persist(Self.trimmed(next))
        return goOn
    }

    /// The file as read at launch, with the chips taken back that do not go given their tries again — written back
    /// when that changed something, so the count of launches holds after a kill too.
    private static func load(_ store: CaptureFileStore) throws -> QueueState {
        let stored = try store.load()
        let revived = revivingUndone(stored)
        guard revived != stored else { return revived }
        do {
            try store.save(revived)
        } catch {
            logger.error("Queue not saved: \(error.localizedDescription, privacy: .public)")
        }
        return revived
    }

    /// A chip taken back that does not go (#674) is on no screen — «Требует внимания» leaves it out — so nobody would
    /// send it again: a launch gives it its tries anew, until its answer brings the deletion. Not forever (#679): after
    /// `undoneRevivalLimit` launches it is dropped with a line in the log — a server that answers it 500 every time
    /// would get `internalErrorLimit` requests each launch for a record nobody sees. It may stay on the server then.
    private static func revivingUndone(_ state: QueueState) -> QueueState {
        var next = state
        next.captures = state.captures.compactMap { capture in
            guard capture.undone, capture.state == .stuck else { return capture }
            guard capture.revivals < undoneRevivalLimit else {
                logger.error("Taken-back chip dropped: it did not go after \(undoneRevivalLimit, privacy: .public) launches")
                return nil
            }
            var revived = capture
            revived.state = .pending
            revived.internalErrors = 0
            revived.revivals += 1
            return revived
        }
        return next
    }

    private static func trimmed(_ state: QueueState) -> QueueState {
        // Only the server's final answers: one that does not go is not done with — it may still be sent or taken off
        // A chip that still owes its deletions is not done with either (#679)
        let finished = state.captures.filter {
            ($0.state == .sent || $0.state == .rejected) && $0.owedDeletions.isEmpty
        }
        guard finished.count > keptFinished else { return state }
        let dropped = Set(finished.prefix(finished.count - keptFinished).map(\.clientId))
        var next = state
        next.captures.removeAll { dropped.contains($0.clientId) }
        return next
    }

    /// A failed write keeps the new state in memory: the worst case is a record sent once more after a restart,
    /// with the same `clientId`.
    private func persist(_ next: QueueState) {
        do {
            try store.save(next)
        } catch {
            Self.logger.error("Queue not saved: \(error.localizedDescription, privacy: .public)")
        }
        publish(next)
    }

    private func publish(_ next: QueueState) {
        current = next
        continuation.yield(next)
    }
}
