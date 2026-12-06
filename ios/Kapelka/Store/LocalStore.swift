import Foundation
import os

/// The phone's copy of the user's data (#481, `ios-offline-sync.md`, раздел 1): SQLite from the system behind one actor.
/// The server stays the source of truth: the copy changes only by its pages, by the records a phrase wrote and by the
/// server's answer to an edit; the phone's own waiting operations lie in the queue and are laid over it when read
/// (`CopyOverlay`).
actor LocalStore {
    private static let logger = Logger(subsystem: "kapelka", category: "local-store")

    /// `Application Support/Kapelka/store.sqlite`, next to the queue.
    static let inApplicationSupport = LocalStore(
        fileURL: URL.applicationSupportDirectory.appending(path: "Kapelka/store.sqlite")
    )

    nonisolated let fileURL: URL
    private var connection: SQLiteConnection?
    /// Bumped by `erase()`: a synchronisation that started before it writes nothing after it.
    private(set) var generation = 0
    private var watchers: [UUID: AsyncStream<Void>.Continuation] = [:]
    /// Bumped by every change of the copy (#500): the check sees whether a row came past the last page. A
    /// synchronisation reads it before it asks for a page (`apply(_:unchangedSince:)`, #521).
    private(set) var revision = 0
    /// `revision` right after the last page of a whole synchronisation or a full load: the copy its `checks` count.
    private var syncedRevision: Int?
    /// `accounts()` until the next change of the copy (#521): Home, the pickers and the check read it often, and each
    /// read parses `checks` for the order.
    private var cachedAccounts: (revision: Int, accounts: [CopyAccount])?

    init(fileURL: URL) {
        self.fileURL = fileURL
    }

    /// Where a full load is written before it takes this copy's place (`CopySync`, `adopt`): `store.loading.sqlite`
    /// next to `store.sqlite`.
    nonisolated var stagingURL: URL {
        let name = fileURL.deletingPathExtension().lastPathComponent
        return fileURL.deletingLastPathComponent().appending(path: "\(name).loading.sqlite")
    }

    // MARK: - Watching

    /// Yields after every change of the copy — a synchronisation that brought something (once, after its last page or
    /// where it stopped, #659), the records of a phrase, an edit's answer, an erase. Each call is its own stream, so
    /// «Записи» and the main screen can both watch.
    func changes() -> AsyncStream<Void> {
        let (stream, continuation) = AsyncStream.makeStream(of: Void.self, bufferingPolicy: .bufferingNewest(1))
        let id = UUID()
        watchers[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { await self?.stopWatching(id) }
        }
        return stream
    }

    private func stopWatching(_ id: UUID) {
        watchers[id] = nil
    }

    private func changed() {
        revision += 1
        wake()
    }

    /// Pages written that the screens have not been woken for yet (#659): a synchronisation of many pages wakes them
    /// once, after its last page — or when it stops short (`settle`).
    private var unannounced = false

    /// The synchronisation is over, whole or cut short: the screens hear of the pages it wrote, once.
    func settle() {
        guard unannounced else { return }
        wake()
    }

    private func wake() {
        unannounced = false
        for continuation in watchers.values {
            continuation.yield()
        }
    }

    /// The numbers the screens show changed, not the copy: the check switched between the phone's numbers and the
    /// server's (#500). Home reads again at once, not with the next change of the copy.
    func numbersChanged() {
        wake()
    }

    // MARK: - Reading

    func meta() throws(StoreError) -> CopyMeta {
        let row = try database().query("SELECT cursor, epoch, owner, synced_at FROM meta WHERE id = 1").first ?? []
        guard row.count == 4 else { return CopyMeta() }
        let syncedAt: Date? = if case let .real(seconds) = row[3] { Date(timeIntervalSince1970: seconds) } else { nil }
        return CopyMeta(cursor: row[0].int ?? 0, epoch: row[1].text, owner: row[2].text, syncedAt: syncedAt)
    }

    /// Every record of the copy, deleted and archived ones too, newest first as the history orders them.
    func records() throws(StoreError) -> [CopyRecord] {
        try database().query("SELECT \(Self.recordColumns) FROM records ORDER BY date DESC, created_at DESC, id DESC")
            .map(Self.record)
    }

    /// The records of the days from `day` (`YYYY-MM-DD`) on, not deleted or archived, newest first: what the quick
    /// chips count from (#655) — the server's `getByUserIdAndDateRange`, without reading the whole history.
    func records(from day: String) throws(StoreError) -> [CopyRecord] {
        try database().query(
            """
            SELECT \(Self.recordColumns) FROM records
            WHERE substr(date, 1, 10) >= ? AND deleted_at IS NULL AND is_archived = 0
            ORDER BY date DESC, created_at DESC, id DESC
            """,
            [.text(day)]
        ).map(Self.record)
    }

    func record(_ id: String) throws(StoreError) -> CopyRecord? {
        try database().query("SELECT \(Self.recordColumns) FROM records WHERE id = ?", [.text(id)]).first.map(Self.record)
    }

    /// In the server's order (`CopyAccount.inServerOrder`, #500).
    func accounts() throws(StoreError) -> [CopyAccount] {
        if let cachedAccounts, cachedAccounts.revision == revision { return cachedAccounts.accounts }
        let accounts = try readAccounts()
        cachedAccounts = (revision, accounts)
        return accounts
    }

    private func readAccounts() throws(StoreError) -> [CopyAccount] {
        let accounts = try database().query("""
            SELECT id, name, kind, currency, opening_balance_minor, opening_date, opening_at, is_hidden, sort_order, seq
            FROM accounts
            """).map { row in
            CopyAccount(
                id: row[0].text ?? "", name: row[1].text ?? "", kind: row[2].text ?? "", currency: row[3].text ?? "UZS",
                openingBalanceMinor: row[4].int ?? 0, openingDate: row[5].text ?? "", openingAt: row[6].text,
                isHidden: row[7].bool, sortOrder: row[8].int ?? 0, seq: row[9].int ?? 0
            )
        }
        return CopyAccount.inServerOrder(accounts, listed: CopyAccount.listed(in: try checks()))
    }

    func moves() throws(StoreError) -> [CopyMove] {
        try database().query("""
            SELECT id, kind, from_account_id, to_account_id, from_amount_minor, to_amount_minor, deal_rate_minor,
              cbu_rate_minor, date, note, created_at, deleted_at, seq
            FROM moves ORDER BY date DESC, created_at DESC, id DESC
            """).map { row in
            CopyMove(
                id: row[0].text ?? "", kind: row[1].text ?? "", fromAccountId: row[2].text, toAccountId: row[3].text ?? "",
                fromAmountMinor: row[4].int, toAmountMinor: row[5].int ?? 0, dealRateMinor: row[6].int,
                cbuRateMinor: row[7].int, date: row[8].text ?? "", note: row[9].text, createdAt: row[10].text,
                deletedAt: row[11].text, seq: row[12].int ?? 0
            )
        }
    }

    func categories() throws(StoreError) -> [CopyCategory] {
        try database().query("""
            SELECT id, type, name, color, is_hidden, is_other, sort_order, preset_key, seq, parent_id
            FROM categories ORDER BY type, sort_order, id
            """).compactMap { row in
            guard let type = row[1].text.flatMap(Record.Kind.init(rawValue:)) else { return nil }
            return CopyCategory(
                id: row[0].text ?? "", type: type, name: row[2].text ?? "", color: row[3].text ?? "mist",
                isHidden: row[4].bool, isOther: row[5].bool, sortOrder: row[6].int ?? 0, presetKey: row[7].text,
                seq: row[8].int ?? 0, parentId: row[9].text
            )
        }
    }

    /// `GET /api/settings` as the last page gave it.
    func settings() throws(StoreError) -> JSONValue? {
        JSONValue(text: try database().query("SELECT json FROM settings WHERE id = 1").first?.first?.text)
    }

    /// `GET /api/rates/usd` as the last page gave it.
    func usdRate() throws(StoreError) -> JSONValue? {
        JSONValue(text: try database().query("SELECT json FROM usd_rate WHERE id = 1").first?.first?.text)
    }

    /// The server's numbers of the last whole synchronisation (`checks`), for #482.
    func checks() throws(StoreError) -> JSONValue? {
        JSONValue(text: try database().query("SELECT checks FROM meta WHERE id = 1").first?.first?.text)
    }

    /// The copy just as the last synchronisation left it, read in one go for the check (#482, #500): `nil` when a row
    /// came past its last page — a phrase's records, an edit's answer, a deletion — which that page's `checks` do not
    /// count yet, and before any synchronisation since the app started.
    func asSynced() throws(StoreError) -> SyncedCopy? {
        guard let syncedRevision, syncedRevision == revision else { return nil }
        return SyncedCopy(
            owner: try meta().owner,
            checks: try checks(), accounts: try accounts(), records: try records(), moves: try moves(),
            usdRate: try usdRate()
        )
    }

    // MARK: - Writing

    /// One page with its cursor and `epoch` — one transaction (раздел 2): a synchronisation cut short goes on from the
    /// last page written. `owner` claims an empty copy; a copy of another account takes nothing
    /// (`StoreError.otherOwner`). `false` — erased since the synchronisation began (`generation`): nothing written.
    /// `unchangedSince` — `revision` before the page was asked for: a row that came into the copy while the page was on
    /// its way — a phrase's records — is not in the server's snapshot, so this page's `checks` do not count it and the
    /// copy is not the synced one (#521). `nil` — nothing came meanwhile.
    @discardableResult
    func apply(
        _ page: SyncPage,
        owner: String,
        generation expected: Int,
        at moment: Date,
        unchangedSince asked: Int? = nil
    ) throws(StoreError) -> Bool {
        guard expected == generation else { return false }
        let untouched = asked.map { $0 == revision } ?? true
        let database = try database()
        let news = try database.transaction { () throws(StoreError) -> Bool in
            let current = try meta()
            if let existing = current.owner, existing != owner { throw .otherOwner }
            let news = try brings(page, over: current, owner: owner)
            try write(page, to: database)
            // A page with more after it keeps the time and the checks of the last whole synchronisation
            let syncedAt: SQLValue = page.hasMore
                ? current.syncedAt.map { .real($0.timeIntervalSince1970) } ?? .null
                : .real(moment.timeIntervalSince1970)
            let kept = try checksColumn()
            let checks: SQLValue = page.checks.map { .text($0.text) } ?? (page.hasMore ? kept : .null)
            try database.run(
                "UPDATE meta SET cursor = ?, epoch = ?, owner = ?, synced_at = ?, checks = ? WHERE id = 1",
                [.int(page.cursor), .text(page.epoch), .text(owner), syncedAt, checks]
            )
            return news || checks != kept
        }
        // Only what the screens show changes them: a synchronisation that brought nothing reads nothing again
        if news {
            revision += 1
            unannounced = true
        }
        if !page.hasMore {
            settle()
            if untouched { syncedRevision = revision }
        }
        return true
    }

    /// The page changes the copy: a row, a tombstone, other settings or rate, the first answer of the server or of
    /// this account. The settings and the rate come whole with every page: the same text is no news.
    private func brings(_ page: SyncPage, over current: CopyMeta, owner: String) throws(StoreError) -> Bool {
        if !page.transactions.isEmpty || !page.accounts.isEmpty || !page.moves.isEmpty || !page.categories.isEmpty
            || !page.deleted.isEmpty || current.epoch != page.epoch || current.owner != owner {
            return true
        }
        let row = try database().query(
            "SELECT (SELECT json FROM settings WHERE id = 1), (SELECT json FROM usd_rate WHERE id = 1)"
        ).first ?? []
        let stored = (settings: row.first?.text, usdRate: row.last?.text)
        return page.settings.map { $0.text != stored.settings } ?? false
            || page.usdRate.map { $0.text != stored.usdRate } ?? false
    }

    /// «Выйти» and another account (раздел 1): no row of the user stays, nor the cursor, the `epoch` and the owner.
    /// `secure_delete` overwrites what is removed, so no amount is left in the file's free pages. The new `generation`.
    /// The file of a full load next to this one goes through its own store (`CopySync.discardStaging`), which closes it
    /// first (#679): a load may have it open, and SQLite's file unlinked while open is an API violation.
    @discardableResult
    func erase() throws(StoreError) -> Int {
        generation += 1
        let database = try database()
        try database.transaction { () throws(StoreError) in
            for table in StoreSchema.dataTables {
                try database.run("DELETE FROM \(table)")
            }
            try database.run(
                "UPDATE meta SET cursor = 0, epoch = NULL, owner = NULL, synced_at = NULL, checks = NULL WHERE id = 1"
            )
        }
        // The rows removed still lie in the log's older frames: they go into the file, overwritten, and the log is cut
        // The rows are gone either way: a checkpoint that fails is logged, and the screens still hear of the erase
        do {
            try database.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        } catch {
            Self.logger.error("Erase: the log not cut, \(String(describing: error), privacy: .public)")
        }
        changed()
        return generation
    }

    /// The records a phrase wrote (`CaptureReply`, раздел 3), at once, not waiting for the next page. Only into a copy
    /// that has the record's account: the phrase goes with the Shortcut token, whose owner may be another account than
    /// the session's, and a record of another account must not appear in this copy. A record already in the copy is
    /// left as it is: the copy's row is the server's, as fresh or fresher.
    func putCaptured(_ records: [CopyRecord]) throws(StoreError) {
        let database = try database()
        let written = try database.transaction { () throws(StoreError) -> Bool in
            var any = false
            for record in records {
                guard
                    let account = record.accountId,
                    try !database.query("SELECT 1 FROM accounts WHERE id = ?", [.text(account)]).isEmpty,
                    try database.query("SELECT 1 FROM records WHERE id = ?", [.text(record.id)]).isEmpty
                else { continue }
                try insert(record, into: database)
                any = true
            }
            return any
        }
        if written { changed() }
    }

    /// The server's answer to an edit or «Вернуть» (раздел 3): the copy shows it at once, before the next page. The row
    /// keeps its number: the page that brings the change writes it whole. A record not in the copy, or one the answer
    /// leaves as it is, is no change: the check after the last page still counts this copy (#528).
    func putAnswer(_ record: CopyRecord) throws(StoreError) {
        let database = try database()
        let written = try database.transaction { () throws(StoreError) -> Bool in
            guard let existing = try self.record(record.id) else { return false }
            var fresh = record
            fresh.seq = existing.seq
            guard fresh != existing else { return false }
            try insert(fresh, into: database)
            return true
        }
        if written { changed() }
    }

    /// The server deleted the record (`DELETE` answered, or 404 «уже удалена»): it is deleted in the copy at once. A
    /// record not in the copy, or deleted already, is no change (#528).
    func markDeleted(_ id: String, at moment: String) throws(StoreError) {
        let touched = try database().update(
            "UPDATE records SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL", [.text(moment), .text(id)]
        )
        if touched > 0 { changed() }
    }

    /// The copy of `other` — a full load (раздел 2, `reset`; раздел 5) — takes the place of this one in one transaction:
    /// the screens see the old copy until the new one is whole. Its owner must be this copy's, or this one has none.
    func adopt(_ other: URL, generation expected: Int) throws(StoreError) -> Bool {
        guard expected == generation else { return false }
        let database = try database()
        try database.run("ATTACH DATABASE ? AS loaded", [.text(other.path(percentEncoded: false))])
        defer { try? database.run("DETACH DATABASE loaded") }
        try database.transaction { () throws(StoreError) in
            let owners = try database.query("SELECT (SELECT owner FROM main.meta), (SELECT owner FROM loaded.meta)")
            let (mine, theirs) = (owners.first?[0].text, owners.first?[1].text)
            if let mine, mine != theirs { throw .otherOwner }
            for table in StoreSchema.dataTables {
                try database.run("DELETE FROM main.\(table)")
                try database.run("INSERT INTO main.\(table) SELECT * FROM loaded.\(table)")
            }
            try database.run("""
                UPDATE main.meta SET (cursor, epoch, owner, synced_at, checks) =
                  (SELECT cursor, epoch, owner, synced_at, checks FROM loaded.meta WHERE id = 1)
                WHERE id = 1
                """)
        }
        changed()
        syncedRevision = revision
        return true
    }

    // MARK: - Rows

    private func write(_ page: SyncPage, to database: SQLiteConnection) throws(StoreError) {
        for record in page.transactions {
            try insert(record, into: database)
        }
        for account in page.accounts {
            try database.run(
                """
                INSERT OR REPLACE INTO accounts (id, name, kind, currency, opening_balance_minor, opening_date, opening_at,
                  is_hidden, sort_order, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    .text(account.id), .text(account.name), .text(account.kind), .text(account.currency),
                    .int(account.openingBalanceMinor), .text(account.openingDate), .optional(account.openingAt),
                    .flag(account.isHidden), .int(account.sortOrder), .int(account.seq),
                ]
            )
        }
        for move in page.moves {
            try database.run(
                """
                INSERT OR REPLACE INTO moves (id, kind, from_account_id, to_account_id, from_amount_minor, to_amount_minor,
                  deal_rate_minor, cbu_rate_minor, date, note, created_at, deleted_at, seq)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    .text(move.id), .text(move.kind), .optional(move.fromAccountId), .text(move.toAccountId),
                    .optional(move.fromAmountMinor), .int(move.toAmountMinor), .optional(move.dealRateMinor),
                    .optional(move.cbuRateMinor), .text(move.date), .optional(move.note), .optional(move.createdAt),
                    .optional(move.deletedAt), .int(move.seq),
                ]
            )
        }
        for category in page.categories {
            try database.run(
                """
                INSERT OR REPLACE INTO categories (
                  id, type, name, color, is_hidden, is_other, sort_order, preset_key, seq, parent_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    .text(category.id), .text(category.type.rawValue), .text(category.name), .text(category.color),
                    .flag(category.isHidden), .flag(category.isOther), .int(category.sortOrder),
                    .optional(category.presetKey), .int(category.seq), .optional(category.parentId),
                ]
            )
        }
        for deletion in page.deleted {
            guard let table = Self.tables[deletion.entity] else { continue }
            try database.run("DELETE FROM \(table) WHERE id = ?", [.text(deletion.id)])
        }
        if let settings = page.settings {
            try database.run("INSERT OR REPLACE INTO settings (id, json) VALUES (1, ?)", [.text(settings.text)])
        }
        if let usdRate = page.usdRate {
            try database.run("INSERT OR REPLACE INTO usd_rate (id, json) VALUES (1, ?)", [.text(usdRate.text)])
        }
    }

    /// The checks kept by a page that brings none.
    private func checksColumn() throws(StoreError) -> SQLValue {
        try database().query("SELECT checks FROM meta WHERE id = 1").first?.first ?? .null
    }

    private static let tables = ["transaction": "records", "account": "accounts", "move": "moves", "category": "categories"]

    private static let recordColumns = """
        id, amount_minor, type, semantic_type, needs_review, description, date, merchant, category_id, account_id, \
        currency, source, client_id, is_archived, created_at, updated_at, deleted_at, seq
        """

    private func insert(_ record: CopyRecord, into database: SQLiteConnection) throws(StoreError) {
        try database.run(
            "INSERT OR REPLACE INTO records (\(Self.recordColumns)) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                .text(record.id), .int(record.amountMinor), .text(record.type.rawValue), .text(record.semanticType),
                .flag(record.needsReview), .text(record.description), .text(record.date), .optional(record.merchant),
                .optional(record.categoryId), .optional(record.accountId), .text(record.currency),
                .optional(record.source), .optional(record.clientId), .flag(record.isArchived),
                .optional(record.createdAt), .optional(record.updatedAt), .optional(record.deletedAt), .int(record.seq),
            ]
        )
    }

    private static func record(_ row: [SQLValue]) -> CopyRecord {
        CopyRecord(
            id: row[0].text ?? "", amountMinor: row[1].int ?? 0,
            type: row[2].text.flatMap(Record.Kind.init(rawValue:)) ?? .expense, semanticType: row[3].text ?? "expense",
            needsReview: row[4].bool, description: row[5].text ?? "", date: row[6].text ?? "", merchant: row[7].text,
            categoryId: row[8].text, accountId: row[9].text, currency: row[10].text ?? "UZS", source: row[11].text,
            clientId: row[12].text, isArchived: row[13].bool, createdAt: row[14].text, updatedAt: row[15].text,
            deletedAt: row[16].text, seq: row[17].int ?? 0
        )
    }

    // MARK: - The file

    /// Opens the file on first use: before the first unlock after a restart it cannot be, and the next call tries again.
    private func database() throws(StoreError) -> SQLiteConnection {
        if let connection { return connection }
        try StoreFile.prepareFolder(fileURL.deletingLastPathComponent())
        let opened = try SQLiteConnection(fileURL: fileURL)
        try opened.execute("PRAGMA secure_delete = ON")
        // WAL (#659): a page's commit is one append, not a journal written and synced beside the file. Safe here: one
        // connection in one process — the screen, the background refresh and the commands share it — and the file is
        // not in a shared container, where a lock kept while suspended gets the app killed. `NORMAL` may lose the last
        // page at a power cut, never break the file: that page comes again from the cursor. `erase` empties the log.
        try opened.execute("PRAGMA journal_mode = WAL")
        try opened.execute("PRAGMA synchronous = NORMAL")
        let version = try opened.query("PRAGMA user_version").first?.first?.int ?? 0
        if version != StoreSchema.version {
            // Another schema: only a copy of the server — emptied and loaded again
            try opened.execute(StoreSchema.drop)
            try opened.execute("PRAGMA user_version = \(StoreSchema.version)")
        }
        try opened.execute(StoreSchema.create)
        // The log holds the rows of the pages until a checkpoint and stays on the disk while the file is open: it is kept
        // out of the backups as the file is. Each opening: SQLite removes it at a clean close and makes it anew
        StoreFile.excludeFromBackup(fileURL)
        for suffix in ["-wal", "-shm"] {
            StoreFile.excludeFromBackup(URL(filePath: fileURL.path(percentEncoded: false) + suffix))
        }
        connection = opened
        return opened
    }

    /// How many statements the connection keeps prepared (#659): the tests see that pages reuse them.
    func preparedStatements() throws(StoreError) -> Int {
        try database().preparedCount
    }

    /// The file is closed and removed: a staging copy of a full load after it is adopted or abandoned.
    func removeFile() {
        connection = nil
        cachedAccounts = nil
        Self.removeFiles(at: fileURL)
    }

    private static func removeFiles(at url: URL) {
        for suffix in ["", "-journal", "-wal", "-shm"] {
            try? FileManager.default.removeItem(at: URL(filePath: url.path(percentEncoded: false) + suffix))
        }
    }
}

/// What `StoreFile` asks of the file system; the simulator keeps no protection class, so the tests watch the ask.
protocol StoreFolderMaking: Sendable {
    func makeFolder(at url: URL, attributes: [FileAttributeKey: Any]) throws
    func setAttributes(_ attributes: [FileAttributeKey: Any], of url: URL) throws
}

struct SystemStoreFolders: StoreFolderMaking {
    func makeFolder(at url: URL, attributes: [FileAttributeKey: Any]) throws {
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: attributes)
    }

    func setAttributes(_ attributes: [FileAttributeKey: Any], of url: URL) throws {
        try FileManager.default.setAttributes(attributes, ofItemAtPath: url.path(percentEncoded: false))
    }
}

/// The folder's protection and the file's place outside the backups (раздел 1, «Защита файла»).
enum StoreFile {
    private static let logger = Logger(subsystem: "kapelka", category: "local-store")

    /// The queue's: the background refresh writes the copy while the phone is locked. The file itself is opened with
    /// the same class (`SQLiteConnection.openFlags`).
    static let protection = FileProtectionType.completeUntilFirstUserAuthentication

    static func prepareFolder(_ folder: URL, with folders: any StoreFolderMaking = SystemStoreFolders()) throws(StoreError) {
        do {
            try folders.makeFolder(at: folder, attributes: [.protectionKey: protection])
            // A folder made before by the queue keeps its class otherwise
            try folders.setAttributes([.protectionKey: protection], of: folder)
        } catch {
            logger.error("Store folder not ready: \(error.localizedDescription, privacy: .public)")
            throw .unavailable
        }
    }

    /// The whole financial history must not reach iCloud or a Mac backup: after a restore it loads from the server.
    static func excludeFromBackup(_ file: URL) {
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var url = file
        do {
            try url.setResourceValues(values)
        } catch {
            logger.error("Store not excluded from backup: \(error.localizedDescription, privacy: .public)")
        }
    }
}
