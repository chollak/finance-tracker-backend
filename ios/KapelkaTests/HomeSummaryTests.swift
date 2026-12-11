import Foundation
import Testing
@testable import Kapelka

/// Home from the copy (#482) as the board «Главная» of the Mini App draws it: the card, the tiles, the queue's line and
/// the newest records.
@Suite("Главная: что показать")
struct HomeSummaryTests {
    private static let nbsp = "\u{00A0}"
    private static let minus = "\u{2212}"
    /// 2026-12-15 12:00 in Tashkent.
    private static let now = Date(timeIntervalSince1970: 1_797_318_000)

    private static func account(
        _ id: String, name: String, currency: String = "UZS", opening: Int = 0, hidden: Bool = false
    ) -> CopyAccount {
        CopyAccount(
            id: id, name: name, kind: "card", currency: currency, openingBalanceMinor: opening,
            openingDate: "2026-11-01", openingAt: nil, isHidden: hidden, sortOrder: 0, seq: 1
        )
    }

    private static func record(
        _ id: String, _ amount: Int, type: Record.Kind = .expense, account: String = "card", date: String = "2026-12-10",
        category: String? = CopyFixtures.food, deleted: Bool = false, created: String? = nil
    ) -> CopyRecord {
        var record = CopyFixtures.record(
            id, seq: 1, amountMinor: amount, type: type, categoryId: category, date: date, accountId: account,
            deletedAt: deleted ? "2026-12-11T00:00:00.000Z" : nil
        )
        if let created { record.createdAt = created }
        return record
    }

    private static let categories = [
        CopyFixtures.category(CopyFixtures.food, seq: 1, name: "Продукты"),
        CopyFixtures.category(CopyFixtures.salary, seq: 2, name: "Зарплата", type: .income),
    ]

    @Test("карточка: крупно — «Всего на 2 счетах» в сумах, под ним счёт по умолчанию с единицей")
    func card() {
        var input = HomeInput()
        input.accounts = [
            Self.account("cash", name: "Наличные", opening: 50_000_000),
            Self.account("card", name: "Карта", opening: 100_000_000),
            Self.account("old", name: "Старая", opening: 1_000_000, hidden: true),
        ]
        input.settings = .object(["defaultAccountId": .string("card")])
        input.records = [Self.record("r1", 2_500_000)]

        let card = HomeSummary.make(input, now: Self.now).card

        #expect(card.title == "Всего на 2 счетах")
        #expect(card.amount == "1\(Self.nbsp)475\(Self.nbsp)000")
        #expect(card.unit == "сум")
        #expect(card.accountsLine == HomeSummary.Line(label: "Карта", value: "975\(Self.nbsp)000\(Self.nbsp)сум"))
        #expect(card.accounts.map(\.label) == ["Наличные", "Карта"])
        #expect(card.missingRateNote == nil)
        // «Сверить остаток» from the card (#670): the total large is not an account — every row carries its balance
        #expect(card.main == nil)
        #expect(card.accounts.map(\.balanceMinor) == [50_000_000, 97_500_000])
        #expect(card.accounts.map(\.currency) == ["UZS", "UZS"])
        #expect(HomeSummary.balances(input).accounts.first { $0.id == "card" }?.balanceMinor == 97_500_000)
    }

    @Test("записи месяца до открытия счёта — в «Расходе», не в остатке, и это сказано под плитками (#927)")
    func recordsBeforeOpening() {
        var input = HomeInput()
        input.accounts = [CopyAccount(
            id: "card", name: "Карта", kind: "card", currency: "UZS", openingBalanceMinor: 100_000_000,
            openingDate: "2026-12-11", openingAt: nil, isHidden: false, sortOrder: 0, seq: 1
        )]
        input.records = [Self.record("after", 2_500_000, date: "2026-12-12")]
        #expect(HomeSummary.make(input, now: Self.now).monthNote == nil)

        input.records.append(Self.record("before", 12_000_000, date: "2026-12-10"))
        #expect(HomeSummary.make(input, now: Self.now).monthNote
            == "Записи до 11 дек в остаток «Карта» не входят: счёт открыт с этого дня")
    }

    @Test("один видимый счёт — без строки итога; без курса долларовый счёт в итог не входит и это сказано")
    func oneAccountAndMissingRate() {
        var input = HomeInput()
        input.accounts = [Self.account("card", name: "Карта")]
        let one = HomeSummary.make(input, now: Self.now).card
        #expect(one.accountsLine == nil)
        #expect(one.title == "Карта")
        #expect(one.main?.target == BalanceTarget(id: "card", name: "Карта", currency: "UZS", balanceMinor: 0))

        input.accounts.append(Self.account("usd", name: "Доллары", currency: "USD", opening: 10_000))
        let card = HomeSummary.make(input, now: Self.now).card
        #expect(card.title == "Всего на 2 счетах")
        #expect(card.accountsLine?.label == "Карта")
        #expect(card.missingRateNote == "Доллары не вошли в итог: курса пока нет")
    }

    @Test("только долларовые счета без курса — крупно счёт, итог строкой под ним")
    func onlyDollarsWithoutRate() {
        var input = HomeInput()
        input.accounts = [
            Self.account("usd", name: "Доллары", currency: "USD", opening: 10_000),
            Self.account("usd2", name: "Карта USD", currency: "USD", opening: 5_000),
        ]
        let card = HomeSummary.make(input, now: Self.now).card
        #expect(card.title == "Доллары")
        #expect(card.unit == "USD")
        #expect(card.accountsLine?.label == "Всего на 2 счетах")
    }

    @Test("плитки месяца — по Ташкенту: доход «+», расход «−», с единицей")
    func tiles() {
        var input = HomeInput()
        input.accounts = [Self.account("card", name: "Карта")]
        input.records = [
            Self.record("r1", 2_500_000),
            Self.record("r2", 100_000_000, type: .income, category: CopyFixtures.salary),
            Self.record("old", 9_900_000, date: "2026-11-30"),
        ]

        let summary = HomeSummary.make(input, now: Self.now)

        #expect(summary.income == HomeSummary.Tile(label: "Доход за декабрь", value: "+1\(Self.nbsp)000\(Self.nbsp)000\(Self.nbsp)сум"))
        #expect(summary.expense == HomeSummary.Tile(label: "Расход за декабрь", value: "\(Self.minus)25\(Self.nbsp)000\(Self.nbsp)сум"))
        #expect(summary.card.share == .share(lead: "В декабре потрачено", percent: "3%", tail: "дохода", bar: 3))
    }

    @Test("строка под балансом: дохода нет — подсказка; расход больше — на сколько")
    func shareLine() {
        #expect(HomeSummary.share(MonthTotals(), month: 10) == .hint(HomeSummary.shareHint))
        #expect(HomeSummary.share(MonthTotals(incomeMinor: 100_000, expenseMinor: 47_000), month: 10)
            == .share(lead: "В октябре потрачено", percent: "47%", tail: "дохода", bar: 47))
        #expect(HomeSummary.share(MonthTotals(incomeMinor: 100_000, expenseMinor: 225_000), month: 10)
            == .over(lead: "Расходы больше дохода на", amount: "1\(Self.nbsp)250\(Self.nbsp)сум"))
    }

    @Test("фразы в очереди — отдельной строкой, в суммы не входят")
    func queued() {
        var input = HomeInput()
        input.accounts = [Self.account("card", name: "Карта", opening: 1_000_000)]
        #expect(HomeSummary.make(input, now: Self.now).queued == nil)

        input.queued = 2
        let summary = HomeSummary.make(input, now: Self.now)
        #expect(summary.queued == "2 в очереди")
        #expect(summary.card.amount == "10\(Self.nbsp)000")
    }

    @Test("сверка не сошлась — остатки, итог и месяц сервера")
    func serverNumbers() throws {
        var input = HomeInput()
        input.accounts = [Self.account("card", name: "Карта"), Self.account("cash", name: "Наличные")]
        input.records = [Self.record("r1", 2_500_000)]
        input.checks = try #require(SyncChecks(.object([
            "cursor": .number(7),
            "accounts": .array([
                .object(["id": .string("card"), "balanceMinor": .number(-2_000_000)]),
                .object(["id": .string("cash"), "balanceMinor": .number(0)]),
            ]),
            "totalMinor": .number(-2_000_000),
            "month": .object([
                "from": .string("2026-12-01"), "to": .string("2026-12-31"), "incomeMinor": .number(0),
                "expenseMinor": .number(2_000_000), "needsReviewCount": .number(0),
            ]),
        ])))
        #expect(HomeSummary.make(input, now: Self.now).card.amount == "\(Self.minus)25\(Self.nbsp)000")

        input.serverCursor = 7
        let summary = HomeSummary.make(input, now: Self.now)
        #expect(summary.card.amount == "\(Self.minus)20\(Self.nbsp)000")
        #expect(summary.card.accountsLine?.value == "\(Self.minus)20\(Self.nbsp)000\(Self.nbsp)сум")
        #expect(summary.expense.value == "\(Self.minus)20\(Self.nbsp)000\(Self.nbsp)сум")
    }

    @Test("последние записи: пять новых по дням, удалённых нет, имя и цвет категории")
    func recent() {
        var input = HomeInput()
        input.categories = Self.categories
        input.records = [
            Self.record("today", 1_800_000, date: "2026-12-15"),
            Self.record("deleted", 100, date: "2026-12-15", deleted: true),
            Self.record("yesterday", 2_500_000, date: "2026-12-14"),
            Self.record("salary", 100_000_000, type: .income, date: "2026-12-10", category: CopyFixtures.salary),
            Self.record("r4", 100, date: "2026-12-09"),
            Self.record("r5", 100, date: "2026-12-08"),
            Self.record("r6", 100, date: "2026-12-07"),
        ]

        let days = HomeSummary.make(input, now: Self.now).days

        // As «Записи» names them (#888)
        #expect(days.map(\.title) == [
            "Сегодня, 15 декабря", "Вчера, 14 декабря", "Четверг, 10 декабря", "Среда, 9 декабря", "Вторник, 8 декабря",
        ])
        #expect(days.flatMap(\.rows).map(\.id) == ["today", "yesterday", "salary", "r4", "r5"])
        let salary = days[2].rows[0]
        #expect(salary.title == "Зарплата")
        #expect(salary.letter == "З")
        #expect(salary.color == "peach")
        #expect(salary.amount == "+1\(Self.nbsp)000\(Self.nbsp)000\(Self.nbsp)сум")
        #expect(salary.isIncome)
        #expect(days[0].rows[0].caption == "кофе")

        // The account after the note, as a row of «Записи» (#888); a record without a note — the account alone
        input.accounts = [Self.account("card", name: "Карта")]
        let named = HomeSummary.make(input, now: Self.now).days
        #expect(named[0].rows[0].caption == "кофе · Карта")
    }
}
