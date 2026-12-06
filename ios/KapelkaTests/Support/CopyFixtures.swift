import Foundation
@testable import Kapelka

/// Rows of a copy as the server gives them (`ios-offline-sync.md`, «Маршрут»).
enum CopyFixtures {
    static let owner = TestSettings.account
    static let otherOwner = "100200300"
    static let card = "acc-card"
    static let food = "cat-food"
    static let cafe = "cat-cafe"
    static let salary = "cat-salary"

    static func record(
        _ id: String,
        seq: Int,
        amountMinor: Int = 2_500_000,
        type: Record.Kind = .expense,
        categoryId: String? = food,
        needsReview: Bool = false,
        description: String = "кофе",
        merchant: String? = nil,
        date: String = "2026-12-01",
        accountId: String? = card,
        clientId: String? = nil,
        deletedAt: String? = nil
    ) -> CopyRecord {
        CopyRecord(
            id: id, amountMinor: amountMinor, type: type, semanticType: type.rawValue, needsReview: needsReview,
            description: description, date: date, merchant: merchant, categoryId: categoryId, accountId: accountId,
            currency: "UZS", source: "miniapp", clientId: clientId, isArchived: false,
            createdAt: "\(date)T09:00:00.000Z", updatedAt: "\(date)T09:00:00.000Z", deletedAt: deletedAt, seq: seq
        )
    }

    static func account(
        _ id: String = card, seq: Int, name: String = "Карта", sortOrder: Int = 0, currency: String = "UZS"
    ) -> CopyAccount {
        CopyAccount(
            id: id, name: name, kind: "card", currency: currency, openingBalanceMinor: 0, openingDate: "2026-10-16",
            openingAt: nil, isHidden: false, sortOrder: sortOrder, seq: seq
        )
    }

    static func category(
        _ id: String,
        seq: Int,
        name: String,
        type: Record.Kind = .expense,
        isHidden: Bool = false,
        color: String = "peach"
    ) -> CopyCategory {
        CopyCategory(
            id: id, type: type, name: name, color: color, isHidden: isHidden, isOther: false, sortOrder: 0,
            presetKey: nil, seq: seq
        )
    }

    static func move(_ id: String, seq: Int) -> CopyMove {
        CopyMove(
            id: id, kind: "adjustment", fromAccountId: nil, toAccountId: card, fromAmountMinor: nil,
            toAmountMinor: 100_000, dealRateMinor: nil, cbuRateMinor: nil, date: "2026-11-01", note: nil,
            createdAt: "2026-11-01T09:00:00.000Z", deletedAt: nil, seq: seq
        )
    }

    static let settings = JSONValue.object(["dailySummary": .bool(true), "timezone": .string("Asia/Tashkent")])
    static let usdRate = JSONValue.object(["effective": .object(["rateMinor": .number(1_260_000)])])
}

extension LocalStore {
    /// Closes the file and removes its folder in one step of the actor (#679): no read between the two opens it again.
    func closeAndRemove(_ folder: URL) {
        removeFile()
        try? FileManager.default.removeItem(at: folder)
    }
}

/// A copy in its own temporary folder, removed with the harness.
final class StoreHarness: Sendable {
    let folder: URL
    let store: LocalStore

    init() throws {
        folder = try TestFolders.make()
        store = LocalStore(fileURL: folder.appending(path: "store.sqlite"))
    }

    // The store may outlive the harness — its properties go after this body, and a model may hold it longer — so the
    // folder goes on the store's actor, after its file is closed: SQLite's file unlinked while open is «vnode unlinked
    // while in use» in the log (#679). A run that ends first leaves the folder to the next one (`TestFolders.root`)
    deinit {
        Task { [store, folder] in await store.closeAndRemove(folder) }
    }

    /// The copy with one record, its account and category, as after a first synchronisation.
    func seeded(owner: String = CopyFixtures.owner, records: [CopyRecord]? = nil) async throws {
        let page = SyncPage(
            epoch: "epoch-1",
            cursor: 10,
            transactions: records ?? [CopyFixtures.record("rec-1", seq: 3)],
            accounts: [CopyFixtures.account(seq: 1)],
            categories: [
                CopyFixtures.category(CopyFixtures.food, seq: 2, name: "Продукты"),
                CopyFixtures.category(CopyFixtures.cafe, seq: 4, name: "Кафе"),
                CopyFixtures.category(CopyFixtures.salary, seq: 5, name: "Зарплата", type: .income),
            ],
            settings: CopyFixtures.settings,
            usdRate: CopyFixtures.usdRate
        )
        try await store.apply(page, owner: owner, generation: store.generation, at: Date())
    }
}
