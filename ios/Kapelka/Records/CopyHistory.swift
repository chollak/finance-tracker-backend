import Foundation

/// What «Записи» read from the phone (#483): the copy with the waiting operations laid over it, its categories and
/// accounts, whether there is a copy at all and when it last came up to the server, and the notes about operations the
/// server did not do as asked.
struct CopyHistory: Equatable, Sendable {
    /// The history as the Mini App shows it: not deleted, not archived, newest first.
    var records: [Record] = []
    var categories: [CopyCategory] = []
    var accounts: [CopyAccount] = []
    var meta = CopyMeta()
    var notes: [OperationNote] = []
    /// Every record of the copy by id, deleted and archived ones too: a note names its record even when it is gone.
    var all: [String: CopyRecord] = [:]
    /// The rate in effect, for the days' totals in сум (#508); `nil` — none yet.
    var usdRateMinor: Int?
}

/// Which state of the copy a read saw (#658): the copy's own counter of changes (an erase bumps it too), the queue's
/// operations and notes laid over it, and the copy's meta — a synchronisation without news writes its moment there
/// and leaves the counter (#659). The same version reads the same — «Записи» and Home skip the read and the work after
/// it.
struct CopyVersion: Equatable, Sendable {
    let revision: Int
    let operations: [RecordOperation]
    let notes: [OperationNote]
    let meta: CopyMeta
    /// The ready records waiting in the queue, laid over the copy (#655, `ReadyRecordsOverlay`).
    var readyRecords: [Capture] = []

    /// The same rows: only the meta differs — «Обновлено …» changes, the list does not.
    func sameRows(as other: CopyVersion) -> Bool {
        revision == other.revision && operations == other.operations && notes == other.notes
            && readyRecords == other.readyRecords
    }

    /// The version without the meta: what Home counts from — it shows no moment of a synchronisation.
    var rows: CopyVersion {
        CopyVersion(revision: revision, operations: operations, notes: notes, meta: CopyMeta(), readyRecords: readyRecords)
    }
}

extension OfflineCopy {
    /// Read before the copy itself: a change between the two only makes the next read happen.
    func version() async -> CopyVersion {
        let queued = await queue.state()
        let revision = await store.revision
        // Unreadable before the first unlock: no meta — the version never matches a read copy's
        let meta = (try? await store.meta()) ?? CopyMeta()
        return CopyVersion(
            revision: revision, operations: queued.operations, notes: queued.notes, meta: meta,
            readyRecords: ReadyRecordsOverlay.waiting(queued.captures)
        )
    }

    /// One read of everything the history shows. A copy that cannot be read yet (before the first unlock) is no copy.
    func history() async -> CopyHistory {
        do {
            let meta = try await store.meta()
            let copy = try await records()
            let categories = try await store.categories()
            let accounts = try await self.accounts()
            let notes = await queue.state().notes
            let usdRate = try await store.usdRate()
            let byId = Dictionary(categories.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            return CopyHistory(
                records: copy.filter(\.isShownInHistory).map { Record(copy: $0, category: $0.categoryId.flatMap { byId[$0] }) },
                categories: categories,
                accounts: accounts,
                meta: meta,
                notes: notes,
                all: Dictionary(copy.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first }),
                usdRateMinor: UsdRate.effectiveMinor(usdRate)
            )
        } catch {
            return CopyHistory()
        }
    }

    /// The account names and currencies for the card of «Записать» (FT-255) and the settings: from the copy, so no
    /// network is needed.
    func recordAccounts() async -> [RecordAccount]? {
        guard let accounts = try? await self.accounts(), !accounts.isEmpty else { return nil }
        return accounts.map(RecordAccount.init(copy:))
    }
}

extension CopyRecord {
    /// The history of the Mini App leaves out deleted and archived records (`historyQuery`); the server answers `404`
    /// to an edit of either (#491), so the phone neither shows nor edits them — a deleted one only comes back by
    /// «Вернуть».
    var isShownInHistory: Bool { !isDeleted && !isArchived }
}

extension Record {
    /// A record of the copy as the screens show it: the category's current name from the copy's categories.
    init(copy: CopyRecord, category: CopyCategory?) {
        self.init(
            id: copy.id, date: copy.date, type: copy.type, amountMinor: copy.amountMinor, currency: copy.currency,
            categoryId: copy.categoryId, category: category?.name ?? "", categoryColor: category?.color,
            accountId: copy.accountId, description: copy.description, merchant: copy.merchant,
            needsReview: copy.needsReview, source: copy.source, createdAt: copy.createdAt, clientId: copy.clientId
        )
    }
}

extension RecordAccount {
    init(copy: CopyAccount) {
        self.init(id: copy.id, name: copy.name, currency: copy.currency, isHidden: copy.isHidden)
    }
}

extension RecordCategory {
    init(copy: CopyCategory) {
        self.init(id: copy.id, type: copy.type, name: copy.name, isHidden: copy.isHidden)
    }
}
