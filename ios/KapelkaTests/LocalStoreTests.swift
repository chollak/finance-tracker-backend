import Foundation
import SQLite3
import Testing
@testable import Kapelka

@Suite("Локальная база: копия данных на телефоне (#481)")
struct LocalStoreTests {
    @Test("пустая база — копии нет: курсор 0, без epoch и владельца")
    func emptyCopy() async throws {
        let harness = try StoreHarness()
        let meta = try await harness.store.meta()
        #expect(meta == CopyMeta())
        #expect(!meta.hasCopy)
        #expect(try await harness.store.records().isEmpty)
    }

    @Test("страница пишется вместе с курсором, epoch и владельцем; настройки и курс — целиком")
    func pageWithCursor() async throws {
        let harness = try StoreHarness()
        let moment = Date(timeIntervalSince1970: 1_796_000_000)
        let page = SyncPage(
            epoch: "epoch-1",
            cursor: 42,
            transactions: [CopyFixtures.record("rec-1", seq: 40), CopyFixtures.record("rec-2", seq: 41, date: "2026-12-02")],
            accounts: [CopyFixtures.account(seq: 1)],
            moves: [CopyFixtures.move("move-1", seq: 2)],
            categories: [CopyFixtures.category(CopyFixtures.food, seq: 3, name: "Продукты")],
            settings: CopyFixtures.settings,
            usdRate: CopyFixtures.usdRate,
            checks: .object(["cursor": .number(42)])
        )
        let written = try await harness.store.apply(page, owner: CopyFixtures.owner, generation: 0, at: moment)

        #expect(written)
        let meta = try await harness.store.meta()
        #expect(meta == CopyMeta(cursor: 42, epoch: "epoch-1", owner: CopyFixtures.owner, syncedAt: moment))
        #expect(try await harness.store.records().map(\.id) == ["rec-2", "rec-1"])
        #expect(try await harness.store.record("rec-1") == CopyFixtures.record("rec-1", seq: 40))
        #expect(try await harness.store.accounts() == [CopyFixtures.account(seq: 1)])
        #expect(try await harness.store.moves() == [CopyFixtures.move("move-1", seq: 2)])
        #expect(try await harness.store.categories().map(\.name) == ["Продукты"])
        #expect(try await harness.store.settings() == CopyFixtures.settings)
        #expect(try await harness.store.usdRate() == CopyFixtures.usdRate)
        #expect(try await harness.store.checks() == .object(["cursor": .number(42)]))
    }

    @Test("подкатегория хранится с родителем (#711)")
    func categoryParent() async throws {
        let harness = try StoreHarness()
        let wife = CopyCategory(
            id: "wife", type: .expense, name: "Жена", color: "rose", isHidden: false, isOther: false, sortOrder: 90,
            presetKey: nil, seq: 4, parentId: CopyFixtures.food
        )
        let page = SyncPage(
            epoch: "epoch-1", cursor: 4, transactions: [], accounts: [], moves: [],
            categories: [CopyFixtures.category(CopyFixtures.food, seq: 3, name: "Продукты"), wife],
            settings: CopyFixtures.settings, usdRate: CopyFixtures.usdRate, checks: .object(["cursor": .number(4)])
        )
        _ = try await harness.store.apply(page, owner: CopyFixtures.owner, generation: 0, at: Date())
        let stored = try await harness.store.categories()
        #expect(stored.first { $0.id == "wife" } == wife)
        #expect(stored.first { $0.id == CopyFixtures.food }?.parentId == nil)
    }

    @Test("промежуточная страница не трогает время синхронизации и прежние checks")
    func middlePage() async throws {
        let harness = try StoreHarness()
        let first = Date(timeIntervalSince1970: 1_796_000_000)
        try await harness.store.apply(
            SyncPage(epoch: "e", cursor: 5, checks: .object(["cursor": .number(5)])),
            owner: CopyFixtures.owner, generation: 0, at: first
        )
        try await harness.store.apply(
            SyncPage(epoch: "e", cursor: 7, hasMore: true, transactions: [CopyFixtures.record("rec-1", seq: 7)]),
            owner: CopyFixtures.owner, generation: 0, at: first.addingTimeInterval(60)
        )
        #expect(try await harness.store.meta().syncedAt == first)
        #expect(try await harness.store.meta().cursor == 7)
        #expect(try await harness.store.checks() == .object(["cursor": .number(5)]))
    }

    @Test("строка из надгробия и новая версия строки заменяют старое")
    func deletionsAndUpdates() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()
        let edited = CopyFixtures.record("rec-1", seq: 12, categoryId: CopyFixtures.cafe, deletedAt: "2026-12-02T10:00:00.000Z")
        try await harness.store.apply(
            SyncPage(
                epoch: "epoch-1",
                cursor: 14,
                transactions: [edited],
                deleted: [CopyDeletion(entity: "category", id: CopyFixtures.salary, seq: 13)]
            ),
            owner: CopyFixtures.owner, generation: 0, at: Date()
        )
        #expect(try await harness.store.record("rec-1") == edited)
        #expect(try await harness.store.categories().map(\.id).sorted() == [CopyFixtures.cafe, CopyFixtures.food])
    }

    @Test("страница другого аккаунта в чужую копию не пишется")
    func otherOwner() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()
        await #expect(throws: StoreError.otherOwner) {
            try await harness.store.apply(
                SyncPage(epoch: "epoch-1", cursor: 99, transactions: [CopyFixtures.record("rec-9", seq: 99)]),
                owner: CopyFixtures.otherOwner, generation: 0, at: Date()
            )
        }
        #expect(try await harness.store.record("rec-9") == nil)
        #expect(try await harness.store.meta().cursor == 10)
    }

    @Test("стереть — ни строки, ни курсора, ни владельца; начатая до стирания синхронизация ничего не пишет")
    func erase() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()
        let before = await harness.store.generation
        try await harness.store.erase()

        #expect(try await harness.store.meta() == CopyMeta())
        #expect(try await harness.store.records().isEmpty)
        #expect(try await harness.store.accounts().isEmpty)
        #expect(try await harness.store.categories().isEmpty)
        #expect(try await harness.store.settings() == nil)
        let late = try await harness.store.apply(
            SyncPage(epoch: "epoch-1", cursor: 11, transactions: [CopyFixtures.record("rec-2", seq: 11)]),
            owner: CopyFixtures.owner, generation: before, at: Date()
        )
        #expect(!late)
        #expect(try await harness.store.records().isEmpty)
    }

    @Test("записи фразы — в копию сразу, но только со счётом этой копии и без затирания строки сервера")
    func captured() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()
        try await harness.store.putCaptured([
            CopyFixtures.record("rec-new", seq: 0),
            CopyFixtures.record("rec-alien", seq: 0, accountId: "acc-of-another"),
            CopyFixtures.record("rec-1", seq: 0, amountMinor: 1),
        ])
        #expect(try await harness.store.record("rec-new")?.seq == 0)
        #expect(try await harness.store.record("rec-alien") == nil)
        #expect(try await harness.store.record("rec-1")?.amountMinor == 2_500_000)
    }

    @Test("ответ правки — в копию сразу, номер строки остаётся")
    func answer() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()
        try await harness.store.putAnswer(CopyFixtures.record("rec-1", seq: 0, categoryId: CopyFixtures.cafe))
        #expect(try await harness.store.record("rec-1") == CopyFixtures.record("rec-1", seq: 3, categoryId: CopyFixtures.cafe))

        try await harness.store.markDeleted("rec-1", at: "2026-12-02T10:00:00.000Z")
        #expect(try await harness.store.record("rec-1")?.deletedAt == "2026-12-02T10:00:00.000Z")
    }

    @Test("ответ на запись не из копии, тот же ответ и удаление без строк копию не меняют: сверка идёт (#528)")
    func answerWithoutChange() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()
        let before = await harness.store.revision

        try await harness.store.putAnswer(CopyFixtures.record("rec-missing", seq: 0, categoryId: CopyFixtures.cafe))
        try await harness.store.putAnswer(CopyFixtures.record("rec-1", seq: 0))
        try await harness.store.markDeleted("rec-missing", at: "2026-12-02T10:00:00.000Z")

        #expect(await harness.store.revision == before)
        #expect(try await harness.store.asSynced() != nil)
        #expect(try await harness.store.record("rec-missing") == nil)
    }

    @Test("ответ, который меняет строку, и первое удаление двигают revision; второе удаление — нет (#528)")
    func answerWithChange() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()
        let before = await harness.store.revision

        try await harness.store.putAnswer(CopyFixtures.record("rec-1", seq: 0, categoryId: CopyFixtures.cafe))
        #expect(await harness.store.revision == before + 1)

        try await harness.store.markDeleted("rec-1", at: "2026-12-02T10:00:00.000Z")
        #expect(await harness.store.revision == before + 2)

        try await harness.store.markDeleted("rec-1", at: "2026-12-03T10:00:00.000Z")
        #expect(await harness.store.revision == before + 2)
        #expect(try await harness.store.record("rec-1")?.deletedAt == "2026-12-02T10:00:00.000Z")
    }

    @Test("полная загрузка занимает место копии целиком")
    func adopt() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()
        let loaded = LocalStore(fileURL: harness.folder.appending(path: "store.loading.sqlite"))
        try await loaded.apply(
            SyncPage(epoch: "epoch-2", cursor: 3, transactions: [CopyFixtures.record("rec-2", seq: 3)],
                     accounts: [CopyFixtures.account(seq: 1)]),
            owner: CopyFixtures.owner, generation: 0, at: Date()
        )
        let adopted = try await harness.store.adopt(loaded.fileURL, generation: 0)
        await loaded.removeFile()

        #expect(adopted)
        #expect(try await harness.store.records().map(\.id) == ["rec-2"])
        #expect(try await harness.store.categories().isEmpty)
        #expect(try await harness.store.meta().epoch == "epoch-2")
        #expect(try await harness.store.meta().cursor == 3)
        #expect(!FileManager.default.fileExists(atPath: loaded.fileURL.path()))
    }

    /// The simulator keeps no protection class (it has no Data Protection), so the ask is checked, not the file.
    @Test("класс защиты папки и файла — до первой разблокировки")
    func protection() throws {
        let folders = RecordedFolders()
        let folder = URL(filePath: "/tmp/kapelka-protection-check")
        try StoreFile.prepareFolder(folder, with: folders)
        #expect(folders.asked == ["make: completeUntilFirstUserAuthentication", "set: completeUntilFirstUserAuthentication"])
        let fileClass = SQLiteConnection.openFlags & 0x0070_0000
        #expect(fileClass == SQLITE_OPEN_FILEPROTECTION_COMPLETEUNTILFIRSTUSERAUTHENTICATION)
    }

    @Test("база не уходит в бэкап")
    func excludedFromBackup() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()
        let values = try harness.store.fileURL.resourceValues(forKeys: [.isExcludedFromBackupKey])
        #expect(values.isExcludedFromBackup == true)
    }

    @Test("база другой схемы — копия загружается заново")
    func oldSchema() async throws {
        let harness = try StoreHarness()
        try await harness.seeded()
        let old = try SQLiteConnection(fileURL: harness.store.fileURL)
        try old.execute("PRAGMA user_version = 0")
        let reopened = LocalStore(fileURL: harness.store.fileURL)
        #expect(try await reopened.meta() == CopyMeta())
        #expect(try await reopened.records().isEmpty)
    }
}

/// The order of the accounts (#500): the server's — `sortOrder`, then the moment each was made. The copy has no such
/// moment, but `checks.accounts` lists them in that order (`tests/syncRoute.test.ts`), so equal `sortOrder` follows it:
/// the big amount on Home is the account the Mini App shows first.
extension LocalStoreTests {
    private static func accountChecks(_ ids: [String]) -> JSONValue {
        .object([
            "cursor": .number(10),
            "accounts": .array(ids.map { .object(["id": .string($0), "balanceMinor": .number(0)]) }),
            "totalMinor": .number(0),
            "month": .object([
                "from": .string("2026-12-01"), "to": .string("2026-12-31"), "incomeMinor": .number(0),
                "expenseMinor": .number(0), "needsReviewCount": .number(0),
            ]),
        ])
    }

    @Test("счета — как на сервере: по sortOrder, при равном — в порядке checks, а не по id")
    func accountsInServerOrder() async throws {
        let harness = try StoreHarness()
        let page = SyncPage(
            epoch: "epoch-1",
            cursor: 10,
            accounts: [
                CopyFixtures.account("acc-a", seq: 1, name: "А", sortOrder: 10),
                CopyFixtures.account("acc-b", seq: 2, name: "Б", sortOrder: 10),
                CopyFixtures.account("acc-c", seq: 3, name: "В", sortOrder: 0),
                CopyFixtures.account("acc-d", seq: 4, name: "Г", sortOrder: 10),
            ],
            // The server made «Б» before «А»; «Г» is not in the checks — after the others of its sortOrder
            checks: Self.accountChecks(["acc-c", "acc-b", "acc-a"])
        )
        try await harness.store.apply(page, owner: CopyFixtures.owner, generation: harness.store.generation, at: Date())

        #expect(try await harness.store.accounts().map(\.id) == ["acc-c", "acc-b", "acc-a", "acc-d"])
    }

    @Test("без checks — по sortOrder, затем по id")
    func accountsWithoutChecks() async throws {
        let harness = try StoreHarness()
        let page = SyncPage(
            epoch: "epoch-1",
            cursor: 10,
            accounts: [
                CopyFixtures.account("acc-b", seq: 1, sortOrder: 10),
                CopyFixtures.account("acc-a", seq: 2, sortOrder: 10),
                CopyFixtures.account("acc-c", seq: 3, sortOrder: 0),
            ]
        )
        try await harness.store.apply(page, owner: CopyFixtures.owner, generation: harness.store.generation, at: Date())

        #expect(try await harness.store.accounts().map(\.id) == ["acc-c", "acc-a", "acc-b"])
    }

    @Test("счета читаются заново после каждого изменения копии: страница, полная загрузка, стирание (#521)")
    func accountsAfterChanges() async throws {
        let harness = try StoreHarness()
        let store = harness.store
        try await harness.seeded()
        #expect(try await store.accounts().map(\.name) == ["Карта"])

        try await store.apply(
            SyncPage(epoch: "epoch-1", cursor: 11, accounts: [CopyFixtures.account(seq: 11, name: "Основная")]),
            owner: CopyFixtures.owner, generation: store.generation, at: Date()
        )
        #expect(try await store.accounts().map(\.name) == ["Основная"])

        let loaded = LocalStore(fileURL: store.stagingURL)
        try await loaded.apply(
            SyncPage(epoch: "epoch-1", cursor: 12, accounts: [CopyFixtures.account(seq: 12, name: "Зарплатная")]),
            owner: CopyFixtures.owner, generation: 0, at: Date()
        )
        #expect(try await store.adopt(loaded.fileURL, generation: store.generation))
        await loaded.removeFile()
        #expect(try await store.accounts().map(\.name) == ["Зарплатная"])

        try await store.erase()
        #expect(try await store.accounts().isEmpty)
    }
}

/// What the store asked of the file system, in order.
private final class RecordedFolders: StoreFolderMaking, @unchecked Sendable {
    private let lock = NSLock()
    private var calls: [String] = []

    var asked: [String] { lock.withLock { calls } }

    func makeFolder(at url: URL, attributes: [FileAttributeKey: Any]) throws {
        record("make", attributes)
    }

    func setAttributes(_ attributes: [FileAttributeKey: Any], of url: URL) throws {
        record("set", attributes)
    }

    private func record(_ kind: String, _ attributes: [FileAttributeKey: Any]) {
        let protection = (attributes[.protectionKey] as? FileProtectionType) == .completeUntilFirstUserAuthentication
            ? "completeUntilFirstUserAuthentication" : "other"
        lock.withLock { calls.append("\(kind): \(protection)") }
    }
}
