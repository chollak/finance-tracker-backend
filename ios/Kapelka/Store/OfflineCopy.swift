import Foundation
import os

/// Why an edit of the copy was not put in the queue (#481).
enum CopyEditFailure: Error, Equatable, Sendable {
    /// No copy: the server has no `/api/sync`, or it never answered. Edits go only with a connection, as before (раздел 3).
    case noCopy
    /// The record is not in the copy: a phrase still in the queue is not a record yet.
    case notInCopy
    /// The queue's file or the copy cannot be opened yet (before the first unlock).
    case unavailable
    /// Archived, or deleted for an edit: the server answers `404` to it (#491); a deleted record comes back only by
    /// «Вернуть».
    case notEditable
}

/// The copy as the screens use it (#481; the history — #483, the main screen — #482): the server's rows with the
/// waiting operations laid over them, the edits that go into the queue, and the synchronisation.
struct OfflineCopy: Sendable {
    private static let logger = Logger(subsystem: "kapelka", category: "offline-copy")

    let store: LocalStore
    let queue: CaptureQueue
    let sync: CopySync
    /// Which server numbers Home shows (#482): they go with the copy, as the copy's checks do (#521).
    let numbers: any BalanceCheckMemory
    var now: @Sendable () -> Date = { Date() }
    /// An operation put in the queue goes at once, as a phrase does; the tests send it themselves.
    var sendsAtOnce = true
    /// Wallet cards → accounts (FT-179): they follow each reading of the copy's accounts (#433, `accounts()`). `nil`
    /// in the tests that do not need them.
    var cards: CardAccountStore?

    // MARK: - Reading

    /// Every record of the copy, newest first, with the waiting edits, deletions and «Вернуть» laid over it (раздел
    /// 3, «Что видит экран»): a refusal of the server takes the change back by itself.
    /// The ready records still in the queue come first, newest first (#655): a chip tapped without a connection
    /// counts at once.
    func records() async throws(StoreError) -> [CopyRecord] {
        let records = try await store.records()
        let state = await queue.state()
        let ready = ReadyRecordsOverlay.records(ReadyRecordsOverlay.waiting(state.captures).reversed(), besides: records)
        return ready + CopyOverlay.apply(state.operations, to: records)
    }

    /// The copy's accounts, hidden ones too. Every screen that reads them — «Записи», «Главная», the card of «Записать»
    /// — reads them here, and the saved cards follow them (#433): a rename on the server reaches the next Apple Pay
    /// payment without the settings being opened. Only a copy synchronised after the settings last read the server
    /// counts, so an older copy never takes a card back (`CardAccountStore.reconcile(withCopy:syncedAt:)`).
    func accounts() async throws(StoreError) -> [CopyAccount] {
        let accounts = try await store.accounts()
        if let cards {
            cards.reconcile(withCopy: accounts.map(RecordAccount.init(copy:)), syncedAt: try await store.meta().syncedAt)
        }
        return accounts
    }

    func record(_ id: String) async throws(StoreError) -> CopyRecord? {
        if let clientId = CopyRecord.queuedClientId(id) {
            let waiting = ReadyRecordsOverlay.waiting(await queue.state().captures).filter { $0.clientId == clientId }
            return ReadyRecordsOverlay.records(waiting).first
        }
        guard let record = try await store.record(id) else { return nil }
        return CopyOverlay.apply(await queue.state().operations, to: [record]).first
    }

    /// Changes of the copy: a page, a phrase's records, an answer, an erase. The queue's own `updates` say when an
    /// operation was added or left.
    func changes() async -> AsyncStream<Void> {
        await store.changes()
    }

    // MARK: - Edits

    /// An edit of the record as the screen shows it; a field equal to what is shown is not sent. `seen` — the fields as
    /// a screen open for a while saw them, the record card (#664): `expected` carries them, so a field that a
    /// synchronisation changed meanwhile and the screen changed too is the server's conflict, not a silent overwrite.
    func edit(
        _ id: String, _ changes: [EditField: EditValue], seen: [EditField: EditValue] = [:]
    ) async throws(CopyEditFailure) {
        // A ready record still in the queue has no server id to edit yet (#655)
        guard CopyRecord.queuedClientId(id) == nil else { throw .notEditable }
        let (record, owner) = try await editable(id)
        guard record.isShownInHistory else { throw .notEditable }
        let current = record.editValues
        let needed = changes.filter { current[$0.key] != $0.value }
        guard let edit = CopyEdit.make(over: record.applying(seen), changes: needed) else { return }
        try await enqueue(RecordOperation(id: UUID(), recordId: id, owner: owner, action: .edit(edit), queuedAt: now()))
    }

    func delete(_ id: String) async throws(CopyEditFailure) {
        // A ready record still in the queue (#655) is taken back as «Отменить» does: out of the queue if it never left
        // the phone, otherwise the records its answer names are deleted when it comes (`unwrite`)
        if let clientId = CopyRecord.queuedClientId(id) {
            try await unwrite(clientId)
            return
        }
        let (record, owner) = try await editable(id)
        guard !record.isArchived else { throw .notEditable }
        guard !record.isDeleted else { return }
        try await enqueue(RecordOperation(id: UUID(), recordId: id, owner: owner, action: .delete, queuedAt: now()))
    }

    /// «Вернуть».
    func restore(_ id: String) async throws(CopyEditFailure) {
        guard CopyRecord.queuedClientId(id) == nil else { throw .notInCopy }
        let (record, owner) = try await editable(id)
        guard !record.isArchived else { throw .notEditable }
        guard record.isDeleted else { return }
        try await enqueue(RecordOperation(id: UUID(), recordId: id, owner: owner, action: .restore, queuedAt: now()))
    }

    /// «Повторить» of a record (#663): a ready record into the queue, as a quick chip's (#655) — laid over the copy at
    /// once (`ReadyRecordsOverlay`), sent with a connection, taken back by `unwrite`.
    func write(_ record: ReadyRecord) async throws(CopyEditFailure) -> Capture {
        let capture: Capture
        do {
            capture = try await queue.addRecord(record)
        } catch {
            throw .unavailable
        }
        if sendsAtOnce {
            Task { [queue] in await queue.flush() }
        }
        return capture
    }

    /// «Отменить» of a quick chip (#655): waiting, it leaves the queue; its request out now — its answer is waited for
    /// first; written, its records are deleted as a swipe deletes them; refused, nothing was written.
    func unwrite(_ clientId: UUID) async throws(CopyEditFailure) {
        let taken: CaptureQueue.TakenBack
        do {
            taken = try await queue.takeBack(clientId)
        } catch {
            throw .unavailable
        }
        switch taken {
        case .removed, .nothing:
            return
        case .afterSending:
            guard sendsAtOnce else { return }
            Task { [queue] in await queue.flush() }
        case let .written(ids):
            for id in ids {
                try await delete(id)
            }
        }
    }

    private func editable(_ id: String) async throws(CopyEditFailure) -> (CopyRecord, String) {
        do {
            let meta = try await store.meta()
            guard meta.hasCopy, let owner = meta.owner else { throw CopyEditFailure.noCopy }
            guard let record = try await record(id) else { throw CopyEditFailure.notInCopy }
            return (record, owner)
        } catch let failure as CopyEditFailure {
            throw failure
        } catch {
            throw .unavailable
        }
    }

    private func enqueue(_ operation: RecordOperation) async throws(CopyEditFailure) {
        do {
            try await queue.addOperation(operation)
        } catch {
            throw .unavailable
        }
        guard sendsAtOnce else { return }
        Task { [queue] in await queue.flush() }
    }

    // MARK: - Synchronisation

    /// «Потянуть вниз»: the operations go, then the copy comes up to the server.
    @discardableResult
    func refresh() async -> SyncResult {
        await queue.flush()
        return await sync.sync(.pull)
    }

    /// The whole copy loaded again (раздел 5: the copy's sums did not match `checks`).
    @discardableResult
    func resync() async -> SyncResult {
        await sync.resync()
    }

    // MARK: - The account

    /// «Выйти» (раздел 1): the copy and the session's operations go; phrases, payments and the deletions of chips taken
    /// back stay (#679).
    func signedOut() async {
        do {
            try await store.erase()
        } catch {
            Self.logger.error("Copy not erased on sign-out: \(String(describing: error), privacy: .public)")
        }
        await accountChanged(to: nil)
    }

    /// One rule for «Выйти», a sign-in of another account and another account the synchronisation found (раздел 1),
    /// once the copy is erased: the operations of the account before and every note about operations go — a conflict's
    /// note holds the server's values of its records — and the server numbers Home showed instead of its own (#521).
    /// Those of `account`, the one now signed in, stay.
    func accountChanged(to account: String?) async {
        // The server numbers Home showed are of the copy just erased. A check still running may write them again: tied
        // to that account, they never count for another's copy (#528)
        numbers.setServerNumbers(nil)
        await sync.discardStaging()
        await queue.dropSessionOperations(keeping: account)
    }

    /// After a sign-in: the operations that waited for it go, then the copy comes up to the server — at once, not
    /// waiting out the 10 s since the synchronisation the ended session failed.
    func afterSignIn() async {
        await queue.flush()
        await sync.sync(.pull)
        // A chip taken back while signed out owes a deletion (#679): the synchronisation just gave the copy its owner
        if await queue.owesDeletions() {
            await queue.flush()
        }
    }

    /// A sign-in: another account than the copy's — the copy and the operations of the one before go. `true` — it was
    /// another account's: the rest of the phone's data of it goes too (`AppServices`).
    @discardableResult
    func signedIn(as account: String) async -> Bool {
        do {
            guard let owner = try await store.meta().owner, owner != account else { return false }
            try await store.erase()
        } catch {
            Self.logger.error("Copy of another account not erased: \(String(describing: error), privacy: .public)")
        }
        await accountChanged(to: account)
        return true
    }

    // MARK: - From the queue

    /// What the queue tells the copy: the server's answers, a phrase's records, and «the operations are all gone».
    static func hooks(store: LocalStore, sync: @escaping @Sendable () async -> Void) -> QueueCopyHooks {
        QueueCopyHooks(
            operationDone: { operation, outcome in
                await answered(operation, outcome, store: store)
            },
            captured: { capture, reply in
                do {
                    try await store.putCaptured(CopyRecord.captured(reply, of: capture, at: Date()))
                } catch {
                    logger.error("Phrase's records not put in the copy: \(String(describing: error), privacy: .public)")
                }
            },
            owner: {
                do {
                    return try await store.meta().owner
                } catch {
                    logger.error("Copy's owner not read: \(String(describing: error), privacy: .public)")
                    return nil
                }
            },
            operationsDrained: sync
        )
    }

    private static func answered(_ operation: RecordOperation, _ outcome: OperationOutcome, store: LocalStore) async {
        guard case let .done(record, _) = outcome else { return }
        do {
            switch (operation.action, record) {
            case (.delete, _):
                try await store.markDeleted(operation.recordId, at: ServerTime.string(Date()))
            case let (_, record?):
                try await store.putAnswer(record)
            case (_, nil):
                return
            }
        } catch {
            logger.error("Answer not put in the copy: \(String(describing: error), privacy: .public)")
        }
    }
}

/// The waiting operations laid over the copy (раздел 3): not written into it, so the next page and a refusal both
/// show what the server has.
enum CopyOverlay {
    static func apply(_ operations: [RecordOperation], to records: [CopyRecord]) -> [CopyRecord] {
        guard !operations.isEmpty else { return records }
        let byRecord = Dictionary(grouping: operations, by: \.recordId)
        return records.map { record in
            (byRecord[record.id] ?? []).reduce(record) { shown, operation in
                var next = shown
                switch operation.action {
                case let .edit(edit):
                    next = shown.applying(edit.changes)
                case .delete:
                    next.deletedAt = shown.deletedAt ?? ServerTime.string(operation.queuedAt)
                case .restore:
                    next.deletedAt = nil
                }
                return next
            }
        }
    }
}

/// Moments as the server writes them: ISO with milliseconds, UTC.
enum ServerTime {
    static func string(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }
}

extension CopyRecord {
    /// The records a phrase or payment wrote, as the copy keeps them until the next page (`CaptureReply`, FT-255):
    /// `clientId` as the server marks them — `<clientId>`, `<clientId>:1`… A record without its day is left for the
    /// next page; one deleted since is not put back.
    static func captured(_ reply: CaptureReply, of capture: Capture, at moment: Date) -> [CopyRecord] {
        let base = capture.clientId.uuidString.lowercased()
        return reply.records.enumerated().compactMap { index, record in
            guard let date = record.date, !record.isDeleted else { return nil }
            return CopyRecord(
                id: record.id, amountMinor: record.amountMinor, type: record.type,
                semanticType: record.semanticType ?? record.type.rawValue, needsReview: record.needsReview,
                description: record.description, date: date, merchant: record.merchant, categoryId: record.categoryId,
                accountId: record.accountId, currency: record.currency,
                source: capture.payment == nil ? "ios_shortcut" : "apple_pay",
                clientId: index == 0 ? base : "\(base):\(index)", isArchived: false,
                createdAt: ServerTime.string(moment), updatedAt: ServerTime.string(moment), deletedAt: nil, seq: 0
            )
        }
    }
}
