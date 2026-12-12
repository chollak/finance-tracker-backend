import Foundation
import Testing
@testable import Kapelka

/// The search and the filters of «Записи» over the copy (#483), by the rules of the Mini App's history (FT-107, FT-116;
/// boards «История · «такси» + Наличные», «История · ничего не найдено»).
@MainActor
@Suite("Записи: поиск и фильтры по копии (#483)")
struct HistorySearchTests {
    private static let cash = "acc-cash"

    private static let records = [
        CopyFixtures.record("taxi-cash", seq: 0, amountMinor: 2_400_000, categoryId: "cat-transport", description: "Такси", date: "2026-10-14", accountId: cash),
        CopyFixtures.record("taxi-card", seq: 0, amountMinor: 3_200_000, categoryId: "cat-transport", description: "Такси домой", date: "2026-10-13"),
        CopyFixtures.record("airport", seq: 0, amountMinor: 8_500_000, categoryId: "cat-transport", description: "ТАКСИ в аэропорт", date: "2026-10-12", accountId: cash),
        CopyFixtures.record("market", seq: 0, amountMinor: 9_400_000, categoryId: CopyFixtures.food, description: "Рынок", date: "2026-10-12", accountId: cash),
        CopyFixtures.record("lunch", seq: 0, amountMinor: 14_500_000, categoryId: CopyFixtures.cafe, description: "Обед с командой", merchant: "Ёлки", date: "2026-10-13"),
    ]

    private func seededList() async throws -> (OfflineHarness, RecordsList) {
        let harness = try OfflineHarness()
        await harness.server.putAccount(Self.cash, name: "Наличные")
        await harness.server.putCategory("cat-transport", name: "Транспорт")
        try await harness.seeded(Self.records)
        let list = harness.makeList()
        await list.reload()
        return (harness, list)
    }

    @Test("запрос: слова и цифры, как на сервере — знаки, точки и запятые разделяют")
    func parse() throws {
        let search = try #require(RecordsSearch("Такси  Наличные"))
        #expect(search.words == ["такси", "наличные"])
        #expect(search.amountDigits == "")
        #expect(RecordsSearch("25 000")?.amountDigits == "25000")
        let mixed = try #require(RecordsSearch("кофе −25,5"))
        #expect(mixed.words == ["кофе"])
        #expect(mixed.amountDigits == "255")
        #expect(RecordsSearch("  , . − ") == nil)
        #expect(RecordsSearch("ёлки")?.words == ["елки"])
    }

    @Test("слово — в заметке, магазине, названии категории или счёта; без регистра и «ё»")
    func wordsMatch() async throws {
        let (harness, list) = try await seededList()
        defer { withExtendedLifetime(harness) {} }

        list.query.text = "такси"
        await list.searchSettled()
        #expect(list.days.flatMap(\.rows).map(\.id) == ["taxi-cash", "taxi-card", "airport"])
        list.query.text = "елки"
        await list.searchSettled()
        #expect(list.days.flatMap(\.rows).map(\.id) == ["lunch"])
        list.query.text = "транспорт наличные"
        await list.searchSettled()
        #expect(list.days.flatMap(\.rows).map(\.id) == ["taxi-cash", "airport"])
    }

    @Test("цифры — начало суммы в целых сумах")
    func amountMatches() async throws {
        let (harness, list) = try await seededList()
        defer { withExtendedLifetime(harness) {} }

        list.query.text = "24 000"
        await list.searchSettled()
        #expect(list.days.flatMap(\.rows).map(\.id) == ["taxi-cash"])
        list.query.text = "такси 8"
        await list.searchSettled()
        #expect(list.days.flatMap(\.rows).map(\.id) == ["airport"])
    }

    @Test("«такси» + Наличные: две записи, строка итога, «Сбросить» снимает всё")
    func filteredByAccount() async throws {
        let (harness, list) = try await seededList()
        defer { withExtendedLifetime(harness) {} }
        #expect(Set(list.accountChips.map(\.name)) == ["Карта", "Наличные"])
        #expect(list.summary == nil)

        list.query.text = "такси"
        list.query.accountId = Self.cash
        await list.searchSettled()

        #expect(list.days.flatMap(\.rows).map(\.id) == ["taxi-cash", "airport"])
        #expect(list.summary == "2 записи · −109\u{00A0}000\u{00A0}сум")
        #expect(list.screen == .list)

        list.resetQuery()
        await list.searchSettled()
        #expect(list.days.flatMap(\.rows).count == 5)
        #expect(list.summary == nil)
    }

    @Test("категория из меню: только её записи; в меню видимые категории по видам, «Другое» в конце")
    func filteredByCategory() async throws {
        let (harness, list) = try await seededList()
        defer { withExtendedLifetime(harness) {} }

        list.query.categoryId = CopyFixtures.food
        await list.searchSettled()
        #expect(list.chosenCategory == "Продукты")
        #expect(list.days.flatMap(\.rows).map(\.id) == ["market"])
        #expect(list.categoryGroups.map(\.title) == ["Расходы", "Доходы"])
        #expect(list.categoryGroups.last?.categories.map(\.name) == ["Зарплата"])
    }

    @Test("«Доходы» и «Расходы» (#959): только записи этого вида; повторное нажатие снимает; категория другого вида снимается")
    func filteredByKind() async throws {
        let harness = try OfflineHarness()
        await harness.server.putCategory("cat-transport", name: "Транспорт")
        try await harness.seeded(Self.records + [
            CopyFixtures.record("salary", seq: 0, amountMinor: 1_200_000_000, type: .income, categoryId: CopyFixtures.salary, description: "Аванс", date: "2026-10-14"),
        ])
        let list = harness.makeList()
        await list.reload()
        defer { withExtendedLifetime(harness) {} }

        list.toggleKind(.income)
        await list.searchSettled()
        #expect(list.query.kind == .income)
        #expect(list.days.flatMap(\.rows).map(\.id) == ["salary"])
        #expect(list.summary == "1 запись · +12\u{00A0}000\u{00A0}000\u{00A0}сум")
        #expect(list.offeredCategoryGroups.map(\.title) == ["Доходы"])

        list.query.categoryId = CopyFixtures.food
        list.toggleKind(.expense)
        await list.searchSettled()
        #expect(list.query.categoryId == CopyFixtures.food)
        #expect(list.days.flatMap(\.rows).map(\.id) == ["market"])

        list.toggleKind(.income)
        #expect(list.query.categoryId == nil)
        list.toggleKind(.income)
        await list.searchSettled()
        #expect(list.query.kind == nil)
        #expect(list.days.flatMap(\.rows).count == 6)
    }

    @Test("месяц (#817): только его записи, вместе с поиском, категорией и счётом; меню — месяцы с записями, новые сверху")
    func filteredByMonth() async throws {
        let harness = try OfflineHarness()
        await harness.server.putAccount(Self.cash, name: "Наличные")
        await harness.server.putCategory("cat-transport", name: "Транспорт")
        try await harness.seeded(Self.records + [
            CopyFixtures.record("taxi-sep", seq: 0, amountMinor: 2_000_000, categoryId: "cat-transport", description: "Такси", date: "2026-09-30", accountId: Self.cash),
        ])
        let list = harness.makeList()
        await list.reload()
        #expect(list.monthChips.map(\.name) == ["Октябрь 2026", "Сентябрь 2026"])

        list.query.month = "2026-09"
        await list.searchSettled()
        #expect(list.chosenMonth == "Сентябрь 2026")
        #expect(list.days.flatMap(\.rows).map(\.id) == ["taxi-sep"])

        list.query.month = "2026-10"
        list.query.text = "такси"
        list.query.accountId = Self.cash
        list.query.categoryId = "cat-transport"
        await list.searchSettled()
        #expect(list.chosenAccount == "Наличные")
        #expect(list.days.flatMap(\.rows).map(\.id) == ["taxi-cash", "airport"])

        list.query.categoryId = CopyFixtures.food
        await list.searchSettled()
        #expect(list.screen == .nothingFound(
            "Ничего нет по запросу «такси», за октябрь 2026, в категории «Продукты», на счёте «Наличные». Попробуйте другое слово или снимите фильтр."
        ))

        list.resetQuery()
        await list.searchSettled()
        #expect(list.days.flatMap(\.rows).count == 6)
    }

    @Test("название месяца фильтра")
    func monthTitle() {
        #expect(RecordsFilters.monthTitle("2026-12") == "Декабрь 2026")
        #expect(RecordsFilters.monthTitle("2026-13") == nil)
        #expect(RecordsFilters.monthTitle("декабрь") == nil)
        #expect(!RecordsQuery(month: "2026-12").isEmpty)
    }

    @Test("ничего не нашлось — что искали и выход")
    func nothingFound() async throws {
        let (harness, list) = try await seededList()
        defer { withExtendedLifetime(harness) {} }

        list.query.text = "такси"
        list.query.accountId = CopyFixtures.card
        list.query.categoryId = CopyFixtures.food
        await list.searchSettled()

        #expect(list.screen == .nothingFound(
            "Ничего нет по запросу «такси», в категории «Продукты», на счёте «Карта». Попробуйте другое слово или снимите фильтр."
        ))
        #expect(list.days.isEmpty)
    }

    @Test("чипы счетов: видимые по порядку; скрытый — только пока выбран")
    func accountChips() {
        let accounts = [
            CopyAccount(id: "b", name: "Наличные", kind: "cash", currency: "UZS", openingBalanceMinor: 0, openingDate: "2026-10-01", openingAt: nil, isHidden: false, sortOrder: 2, seq: 1),
            CopyAccount(id: "a", name: "Карта", kind: "card", currency: "UZS", openingBalanceMinor: 0, openingDate: "2026-10-01", openingAt: nil, isHidden: false, sortOrder: 1, seq: 2),
            CopyAccount(id: "h", name: "Старая", kind: "card", currency: "UZS", openingBalanceMinor: 0, openingDate: "2026-10-01", openingAt: nil, isHidden: true, sortOrder: 0, seq: 3),
        ]
        #expect(RecordsFilters.accountChips(accounts, chosen: nil).map(\.name) == ["Карта", "Наличные"])
        #expect(RecordsFilters.accountChips(accounts, chosen: "h").map(\.name) == ["Старая", "Карта", "Наличные"])
    }
}
