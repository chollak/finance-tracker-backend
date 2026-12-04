import Foundation
import Testing
@testable import Kapelka

/// The copy's file in WAL (#659): faster pages, and still nothing of an erased copy left on the disk.
@Suite("Копия в WAL (#659)")
struct LocalStoreWALTests {
    private static let marker = "метка-659-стереть"

    private static func bytes(of harness: StoreHarness) -> Data {
        ["store.sqlite", "store.sqlite-wal", "store.sqlite-journal"].reduce(into: Data()) { all, name in
            let url = harness.folder.appending(path: name)
            all.append((try? Data(contentsOf: url)) ?? Data())
        }
    }

    @Test("страница пишется в журнал WAL рядом с файлом")
    func writesIntoTheLog() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()

        let log = harness.folder.appending(path: "store.sqlite-wal")
        #expect(FileManager.default.fileExists(atPath: log.path(percentEncoded: false)))
    }

    @Test("файл, журнал WAL и его индекс — не в бэкапе iCloud: в журнале строки страниц")
    func logOutOfBackups() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()

        for name in ["store.sqlite", "store.sqlite-wal", "store.sqlite-shm"] {
            let values = try harness.folder.appending(path: name).resourceValues(forKeys: [.isExcludedFromBackupKey])
            #expect(values.isExcludedFromBackup == true, "\(name)")
        }
    }

    @Test("строка страницы не записалась — курсор и остальные строки страницы остаются как были")
    func pageWithCursorIsOneTransaction() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()
        // Another connection to the same file: a row named «boom» cannot be inserted
        let other = try SQLiteConnection(fileURL: harness.folder.appending(path: "store.sqlite"))
        try other.execute("""
            CREATE TRIGGER boom BEFORE INSERT ON records WHEN NEW.id = 'boom'
            BEGIN SELECT RAISE(ABORT, 'boom'); END
            """)

        await #expect(throws: StoreError.self) {
            try await harness.store.apply(
                SyncPage(
                    epoch: "epoch-1",
                    cursor: 20,
                    transactions: [CopyFixtures.record("ok", seq: 11), CopyFixtures.record("boom", seq: 12)]
                ),
                owner: CopyFixtures.owner, generation: 0, at: Date()
            )
        }

        #expect(try await harness.store.meta().cursor == 10)
        #expect(try await harness.store.record("ok") == nil)
    }

    @Test("стереть — ни в файле, ни в журнале не остаётся байтов стёртой записи")
    func eraseLeavesNothing() async throws {
        let harness = try StoreHarness()
        try await harness.seeded(records: [CopyFixtures.record("rec-1", seq: 3, description: Self.marker)])
        // A later version of the row: the older one stays in the log's frames until they are overwritten
        try await harness.store.putAnswer(CopyFixtures.record("rec-1", seq: 3, description: Self.marker + "-2"))
        #expect(Self.bytes(of: harness).range(of: Data(Self.marker.utf8)) != nil)

        try await harness.store.erase()

        #expect(Self.bytes(of: harness).range(of: Data(Self.marker.utf8)) == nil)
    }

    @Test("подготовленные выражения не копятся: 30 страниц — те же несколько выражений")
    func statementsReused() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()
        let after = try await harness.store.preparedStatements()
        for page in 0..<30 {
            try await harness.store.apply(
                SyncPage(
                    epoch: "epoch-1",
                    cursor: 11 + page,
                    transactions: [CopyFixtures.record("rec-p\(page)", seq: 11 + page)],
                    settings: CopyFixtures.settings
                ),
                owner: CopyFixtures.owner, generation: 0, at: Date()
            )
        }

        #expect(try await harness.store.preparedStatements() <= after + 2)
        #expect(try await harness.store.records().count == 31)
    }
}
