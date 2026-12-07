import Foundation
import Testing
@testable import Kapelka

/// The quick chips of the capture sheet (#655): the rule of the server's `FREQUENT_RECORDS_RULE` over the copy, the
/// starters of a newcomer, the account each chip writes to.
@Suite("Частые траты: чипы над полем (#655)")
struct QuickChipsTests {
    /// `tests/fixtures/frequentRecords.json` — the sets `tests/frequentRecordsParity.test.ts` runs on the server.
    private struct Fixture: Decodable {
        struct RecordSet: Decodable {
            let name: String
            let today: String
            let records: [Row]
            let expected: [FrequentRecord]

            var copyRecords: [CopyRecord] {
                records.map { row in
                    CopyRecord(
                        id: row.id, amountMinor: row.amountMinor, type: row.type, semanticType: row.semanticType,
                        needsReview: row.needsReview, description: row.description, date: row.date, merchant: nil,
                        categoryId: row.categoryId, accountId: row.accountId, currency: row.currency, source: row.source ?? "telegram",
                        clientId: nil, isArchived: row.isArchived ?? false, createdAt: row.createdAt, updatedAt: nil,
                        deletedAt: row.deletedAt, seq: 1
                    )
                }
            }
        }

        struct Row: Decodable {
            let id: String
            let date: String
            let type: Record.Kind
            let semanticType: String
            let needsReview: Bool
            let categoryId: String?
            let amountMinor: Int
            let currency: String
            let description: String
            let accountId: String?
            let createdAt: String?
            let isArchived: Bool?
            let deletedAt: String?
            let source: String?
        }

        let sets: [RecordSet]

        static func load() throws -> Fixture {
            let url = MoneyCasesFile.repository.appending(path: "tests/fixtures/frequentRecords.json")
            return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        }
    }

    /// Amounts are grouped by non-breaking spaces: compared with plain ones.
    private static func plain(_ text: String) -> String {
        text.replacingOccurrences(of: "\u{00A0}", with: " ")
    }

    private static func category(_ id: String, _ name: String, preset: String?, hidden: Bool = false) -> CopyCategory {
        CopyCategory(
            id: id, type: .expense, name: name, color: "rose", isHidden: hidden, isOther: false, sortOrder: 0,
            presetKey: preset, seq: 1
        )
    }

    private static let starterCategories = [
        category("cafe", "Кафе", preset: "cafe"),
        category("transport", "Транспорт", preset: "transport"),
        category("groceries", "Продукты", preset: "groceries"),
    ]

    @Test("телефон выбирает те же частые траты, что сервер, на каждом общем наборе записей")
    func sameAsServer() throws {
        let fixture = try Fixture.load()
        #expect(fixture.sets.count >= 2)
        for set in fixture.sets {
            #expect(FrequentRecords.pick(set.copyRecords, today: set.today) == set.expected, "\(set.name)")
        }
    }

    @Test("период — 30 дней по сегодняшний включительно")
    func period() {
        #expect(FrequentRecords.firstDay(endingOn: "2026-12-05") == "2026-11-06")
        #expect(FrequentRecords.firstDay(endingOn: "2026-03-01") == "2026-01-31")
    }

    @Test("новичку — четыре стартовых чипа на счёт по умолчанию")
    func startersForNewcomer() {
        let chips = QuickChips.make(
            frequent: [],
            categories: Self.starterCategories,
            accounts: [CopyFixtures.account("cash", seq: 1, name: "Наличные"), CopyFixtures.account("card", seq: 1)],
            defaultAccountId: "card"
        )
        #expect(chips.map(\.name) == ["Кофе", "Такси", "Обед", "Продукты"])
        #expect(chips.map { Self.plain($0.amount) } == ["25 000", "18 000", "45 000", "150 000"])
        #expect(chips.map(\.record.categoryId) == ["cafe", "transport", "cafe", "groceries"])
        #expect(Set(chips.map(\.record.accountId)) == ["card"])
        #expect(chips.first.map { Self.plain($0.accessibilityLabel) } == "Записать сразу: Кофе, 25 000 сум")
    }

    @Test("стартовый чип скрытой или переименованной без ключа категории не показывается")
    func starterNeedsVisiblePreset() {
        let chips = QuickChips.make(
            frequent: [],
            categories: [Self.category("cafe", "Кафе", preset: "cafe", hidden: true), Self.category("t", "Такси", preset: nil)],
            accounts: [],
            defaultAccountId: nil
        )
        #expect(chips.isEmpty)
    }

    @Test("частые вместо стартовых; без записки — название категории; скрытая категория — без чипа")
    func frequentChips() {
        let frequent = [
            FrequentRecord(categoryId: "cafe", note: "", amountMinor: 2_500_000, currency: "UZS", accountId: "card", count: 4),
            FrequentRecord(categoryId: "hidden", note: "сигареты", amountMinor: 3_000_000, currency: "UZS", accountId: "card",
                           count: 3),
        ]
        let chips = QuickChips.make(
            frequent: frequent,
            categories: Self.starterCategories + [Self.category("hidden", "Скрытая", preset: nil, hidden: true)],
            accounts: [CopyFixtures.account("card", seq: 1)],
            defaultAccountId: "card"
        )
        #expect(chips.map(\.name) == ["Кафе"])
        #expect(chips.first?.record.note == "")
        #expect(chips.first?.record.categoryName == "Кафе")
    }

    @Test("счёт: свой, пока виден; иначе по умолчанию той же валюты; без счёта этой валюты — чипа нет")
    func accountOfChip() {
        let frequent = [
            FrequentRecord(categoryId: "cafe", note: "Обед", amountMinor: 4_500_000, currency: "UZS", accountId: "cash", count: 5),
            FrequentRecord(categoryId: "cafe", note: "кофе", amountMinor: 2_500_000, currency: "UZS", accountId: "gone", count: 4),
            FrequentRecord(categoryId: "cafe", note: "Starbucks", amountMinor: 450, currency: "USD", accountId: "usd", count: 3),
        ]
        let chips = QuickChips.make(
            frequent: frequent,
            categories: Self.starterCategories,
            accounts: [CopyFixtures.account("card", seq: 1), CopyFixtures.account("cash", seq: 1, name: "Наличные")],
            defaultAccountId: "card"
        )
        #expect(chips.map(\.name) == ["Обед", "кофе"])
        #expect(chips.map(\.record.accountId) == ["cash", "card"])
    }

    @Test("без счетов в копии счёт не указывается — сервер берёт счёт по умолчанию")
    func noAccounts() {
        let frequent = [
            FrequentRecord(categoryId: "cafe", note: "Starbucks", amountMinor: 450, currency: "USD", accountId: "usd", count: 3),
        ]
        let chips = QuickChips.make(frequent: frequent, categories: Self.starterCategories, accounts: [], defaultAccountId: nil)
        #expect(chips.map { Self.plain($0.amount) } == ["4,50"])
        #expect(chips.first?.record.accountId == nil)
    }
}
