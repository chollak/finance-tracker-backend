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
