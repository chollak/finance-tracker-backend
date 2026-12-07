import Foundation
import Testing
@testable import Kapelka

/// «Сколько можно тратить сегодня» (roadmap №7).
@Suite("План месяца: сколько можно тратить сегодня")
struct MonthPlanTests {
    private static let nbsp = "\u{00A0}"

    @Test("остаток плана без регулярных — поровну на оставшиеся дни, минус потраченное сегодня")
    func today() {
        // Plan 3 000 000; spent 1 200 000 of it, 50 000 today; 450 000 of regular payments ahead; 10 days left
        let plan = MonthPlan.make(
            planMinor: 300_000_000, spentMinor: 120_000_000, spentTodayMinor: 5_000_000, upcomingMinor: 45_000_000,
            daysLeft: 10
        )
        // (3 000 000 − 1 150 000 − 450 000) / 10 = 140 000; minus 50 000 today = 90 000
        #expect(plan.state == .today)
        #expect(plan.lead == "Можно тратить сегодня")
        #expect(plan.amount == "90\(Self.nbsp)000\(Self.nbsp)сум")
        #expect(plan.bar == 40)
        #expect(plan.detail == "Потрачено 40% плана · до конца месяца 10 дней, впереди регулярные 450\(Self.nbsp)000\(Self.nbsp)сум")
    }

    @Test("сегодня потрачено больше своей доли — «сверх плана на»; месяц превышен — «план превышен на»")
    func over() {
        let today = MonthPlan.make(planMinor: 300_000_000, spentMinor: 100_000_000, spentTodayMinor: 40_000_000, upcomingMinor: 0, daysLeft: 20)
        // (3 000 000 − 600 000) / 20 = 120 000 − 400 000 = −280 000
        #expect(today.state == .todayOver)
        #expect(today.amount == "280\(Self.nbsp)000\(Self.nbsp)сум")
        #expect(today.detail == "Потрачено 33% плана · до конца месяца 20 дней")

        let month = MonthPlan.make(planMinor: 300_000_000, spentMinor: 325_000_000, spentTodayMinor: 0, upcomingMinor: 0, daysLeft: 1)
        #expect(month.state == .monthOver)
        #expect(month.lead == "План месяца превышен на")
        #expect(month.amount == "250\(Self.nbsp)000\(Self.nbsp)сум")
        #expect(month.bar == 100)
        #expect(month.detail.hasSuffix("1 день"))
    }

    @Test("план из настроек: целое больше нуля; подсказка — средний месяц из трёх, вверх до 100 000")
    func settingsAndSuggestion() {
        #expect(MonthPlan.planMinor(.object(["monthPlanMinor": .number(800_000_000)])) == 800_000_000)
        #expect(MonthPlan.planMinor(.object(["monthPlanMinor": .null])) == nil)
        #expect(MonthPlan.planMinor(.object(["monthPlanMinor": .number(0)])) == nil)
        #expect(MonthPlan.planMinor(nil) == nil)

        #expect(MonthPlan.suggestion([
            MonthTotals(incomeMinor: 0, expenseMinor: 700_000_000),
            MonthTotals(incomeMinor: 0, expenseMinor: 812_345_600),
            MonthTotals(),
        ]) == 760_000_000)
        #expect(MonthPlan.suggestion([MonthTotals()]) == nil)
    }

    @Test("главная: с планом карточка говорит «Можно тратить сегодня»; без плана — подсказка плана")
    func home() {
        var input = HomeInput()
        input.accounts = [CopyFixtures.account(seq: 1)]
        input.categories = [CopyFixtures.category(CopyFixtures.food, seq: 1, name: "Продукты")]
        input.records = [
            CopyFixtures.record("nov", seq: 0, amountMinor: 600_000_000, date: "2026-11-10"),
            CopyFixtures.record("dec", seq: 0, amountMinor: 100_000_000, date: "2026-12-10"),
        ]
        // 2026-12-15 12:00 in Tashkent: 17 days left
        let now = Date(timeIntervalSince1970: 1_797_318_000)
        let without = HomeSummary.make(input, now: now)
        #expect(without.card.plan == nil)
        #expect(without.planSuggestionMinor == 600_000_000)

        input.settings = .object(["monthPlanMinor": .number(300_000_000)])
        let with = HomeSummary.make(input, now: now)
        #expect(with.planMinor == 300_000_000)
        // (3 000 000 − 1 000 000) / 17 = 117 647,05… → 117 647 сум
        #expect(with.card.plan?.amount == "117\(Self.nbsp)647\(Self.nbsp)сум")
    }
}

@Suite("Прогноз остатка на конец месяца (роадмап №8)")
struct MonthForecastTests {
    @Test("остаток сейчас минус темп месяца на оставшиеся дни и регулярные; в первые дни — нет")
    func forecast() throws {
        let forecast = try #require(MonthForecast.make(
            totalMinor: 500_000_000, spentMinor: 150_000_000, upcomingMinor: 45_000_000, dayOfMonth: 15,
            daysInMonth: 31, monthName: "декабре", lastDay: "31 декабря"
        ))
        // 1 500 000 / 15 = 100 000 a day × 16 days = 1 600 000; 5 000 000 − 1 600 000 − 450 000 = 2 950 000
        #expect(forecast.title == "К 31 декабря останется ≈\u{00A0}2\u{00A0}950\u{00A0}000\u{00A0}сум")
        #expect(forecast.detail == "Если тратить, как в декабре, — 100\u{00A0}000\u{00A0}сум в день, и регулярные 450\u{00A0}000\u{00A0}сум. Будущие доходы не учтены.")
        #expect(!forecast.isShort)
        #expect(MonthForecast.make(
            totalMinor: 0, spentMinor: 1, upcomingMinor: 0, dayOfMonth: 4, daysInMonth: 31, monthName: "", lastDay: ""
        ) == nil)
    }
}

@Suite("Итоги месяца (роадмап №5)")
struct MonthRecapTests {
    @Test("первая неделя месяца — итоги прошлого: потрачено, сравнение, три категории; уведомление 1-го в 10:00")
    func recap() throws {
        var input = HomeInput()
        input.accounts = [CopyFixtures.account(seq: 1)]
        input.categories = [
            CopyFixtures.category(CopyFixtures.food, seq: 1, name: "Продукты"),
            CopyFixtures.category(CopyFixtures.cafe, seq: 2, name: "Кафе"),
        ]
        input.records = [
            CopyFixtures.record("oct", seq: 0, amountMinor: 100_000_000, date: "2026-10-05"),
            CopyFixtures.record("nov1", seq: 0, amountMinor: 60_000_000, date: "2026-11-05"),
            CopyFixtures.record("nov2", seq: 0, amountMinor: 30_000_000, categoryId: CopyFixtures.cafe, date: "2026-11-20"),
        ]
        // 2026-12-02 12:00 in Tashkent
        let early = HomeSummary.make(input, now: Date(timeIntervalSince1970: 1_796_194_800))
        let recap = try #require(early.recap)
        #expect(recap.title == "Итоги ноября")
        #expect(recap.spent == "Потрачено 900\u{00A0}000\u{00A0}сум · на 10% меньше, чем в октябре")
        #expect(recap.top == ["Продукты — 600\u{00A0}000\u{00A0}сум", "Кафе — 300\u{00A0}000\u{00A0}сум"])
        // 2026-12-15: the recap is gone
        #expect(HomeSummary.make(input, now: Date(timeIntervalSince1970: 1_797_318_000)).recap == nil)

        let reminder = try #require(RegularReminder.recap(now: Date(timeIntervalSince1970: 1_797_318_000)))
        #expect(reminder.day == "2027-01-01")
        #expect(reminder.title == "Итоги месяца")
        #expect(reminder.body == "Декабрь закончился — итоги месяца на главной Kapelka")
    }
}
