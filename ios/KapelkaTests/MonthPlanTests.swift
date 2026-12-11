import Foundation
import Testing
@testable import Kapelka

/// The month's plan on Home's balance (roadmap №7, #815).
@Suite("План месяца: сколько ещё можно в день")
struct MonthPlanTests {
    private static let nbsp = "\u{00A0}"

    @Test("можно ещё в день: (план − потрачено) / оставшиеся дни включая сегодня, не меньше нуля (#815)")
    func perDay() {
        #expect(MonthPlan.perDayMinor(planMinor: 300_000_000, spentMinor: 120_000_000, daysLeft: 10) == 18_000_000)
        // The last day: all that is left
        #expect(MonthPlan.perDayMinor(planMinor: 300_000_000, spentMinor: 290_000_000, daysLeft: 1) == 10_000_000)
        // Over the plan — zero, not a negative
        #expect(MonthPlan.perDayMinor(planMinor: 300_000_000, spentMinor: 325_000_000, daysLeft: 5) == 0)
        // No days given — one day, not a division by zero
        #expect(MonthPlan.perDayMinor(planMinor: 300_000_000, spentMinor: 0, daysLeft: 0) == 300_000_000)
        #expect(MonthPlan.perDayMinor(planMinor: 300_000_000, spentMinor: 0, daysLeft: 7) == 42_857_142)
    }

    @Test("ожидаемые до конца месяца регулярные откладываются до деления на дни")
    func perDayWithRegular() {
        // (3 000 000 − 1 200 000 − 450 000) / 10 = 135 000
        #expect(MonthPlan.perDayMinor(
            planMinor: 300_000_000, spentMinor: 120_000_000, upcomingMinor: 45_000_000, daysLeft: 10
        ) == 13_500_000)
        // The regular payments take more than is left — zero
        #expect(MonthPlan.perDayMinor(
            planMinor: 300_000_000, spentMinor: 280_000_000, upcomingMinor: 45_000_000, daysLeft: 3
        ) == 0)
        let plan = MonthPlan.make(
            planMinor: 300_000_000, spentMinor: 120_000_000, upcomingMinor: 45_000_000, daysLeft: 10, lastDay: "31 декабря"
        )
        #expect(plan.amount == "135\(Self.nbsp)000\(Self.nbsp)сум")
        // Nothing more under the line: the caption is long already
        #expect(plan.tail == "в день до 31 декабря")
        #expect(plan.spent == "Потрачено 1\(Self.nbsp)200\(Self.nbsp)000 из 3\(Self.nbsp)000\(Self.nbsp)000\(Self.nbsp)сум")
    }

    @Test("баланс с планом: «Потрачено X из Y сум» с полосой и «Можно ещё N в день до 31 декабря»")
    func within() {
        let plan = MonthPlan.make(planMinor: 300_000_000, spentMinor: 120_000_000, daysLeft: 10, lastDay: "31 декабря")
        #expect(plan.state == .within)
        #expect(plan.spent == "Потрачено 1\(Self.nbsp)200\(Self.nbsp)000 из 3\(Self.nbsp)000\(Self.nbsp)000\(Self.nbsp)сум")
        #expect(plan.lead == "Можно ещё")
        #expect(plan.amount == "180\(Self.nbsp)000\(Self.nbsp)сум")
        #expect(plan.tail == "в день до 31 декабря")
        #expect(plan.bar == 40)
    }

    @Test("месяц сверх плана — «План превышен на», полоса полная")
    func over() {
        let month = MonthPlan.make(planMinor: 300_000_000, spentMinor: 325_000_000, daysLeft: 1, lastDay: "31 декабря")
        #expect(month.state == .monthOver)
        #expect(month.lead == "План превышен на")
        #expect(month.amount == "250\(Self.nbsp)000\(Self.nbsp)сум")
        #expect(month.tail == nil)
        #expect(month.bar == 100)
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

    @Test("главная: с планом карточка говорит «Можно ещё N в день»; без плана — подсказка плана")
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
        #expect(with.card.plan?.tail == "в день до 31\(Self.nbsp)декабря")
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

    @Test("темп — по дням с первой записи, как «В среднем в день» в «Обзоре» (#927)")
    func forecastFromFirstRecord() throws {
        // Recording began on the 11th: 1 500 000 over 5 days is 300 000 a day, not 1 500 000 / 15
        let forecast = try #require(MonthForecast.make(
            totalMinor: 500_000_000, spentMinor: 150_000_000, upcomingMinor: 0, dayOfMonth: 15,
            daysInMonth: 31, monthName: "декабре", lastDay: "31 декабря", firstRecordedDay: 11
        ))
        #expect(forecast.detail.contains("300\u{00A0}000\u{00A0}сум в день"))
        #expect(MonthForecast.make(
            totalMinor: 0, spentMinor: 1, upcomingMinor: 0, dayOfMonth: 15, daysInMonth: 31, monthName: "", lastDay: "",
            firstRecordedDay: 12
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
        #expect(reminder.body == "Декабрь закончился — итоги месяца в «Обзоре» Kapelka")
    }
}
