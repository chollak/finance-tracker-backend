import Foundation
import Testing
@testable import Kapelka

/// Analytics of the phone (#656): the periods of a week and a year, the words of the boards, and the model that counts
/// them from the copy — off the main thread, once per change of it.
@MainActor
@Suite("Аналитика: периоды, слова и модель")
struct AnalyticsTests {
    private static func book(_ name: String = "the middle of October") throws -> (AnalyticsBook, Int) {
        let file = try AnalyticsCasesFile.load()
        let analytics = try #require(file.cases.first { $0.name.hasPrefix(name) })
        let book = AnalyticsBook.make(
            records: analytics.transactions.map(\.copy),
            categories: analytics.categories.map(\.copy),
            accounts: [],
            usdRate: analytics.usdRate.map {
                .object(["effective": .object(["rateMinor": .number(Double($0.rateMinor)), "source": .string($0.source)])])
            }
        )
        return (book, try #require(DayNumber.of(analytics.today)))
    }

    private static func page(
        _ book: AnalyticsBook, _ kind: Record.Kind, _ span: AnalyticsSpan, at day: Int, today: Int
    ) -> AnalyticsPage {
        AnalyticsPage.make(AnalyticsReport.make(book, kind: kind, period: .containing(day, span: span), today: today))
    }

    @Test("дни: туда и обратно, понедельник, високосный февраль")
    func days() throws {
        let day = try #require(DayNumber.of("2026-12-06"))
        #expect(DayNumber.text(day) == "2026-12-06")
        #expect(DayNumber.weekday(day) == 6)
        #expect(DayNumber.of("2026-10-07T05:30:00.000Z") == DayNumber.of("2026-10-07"))
        #expect(DayNumber.of("2026-02-29") == nil)
        #expect(DayNumber.of("2028-02-29").map(DayNumber.text) == "2028-02-29")
        let week = AnalyticsPeriod.containing(day, span: .week)
        #expect(DayNumber.text(week.from) == "2026-11-30")
        #expect(DayNumber.text(week.to) == "2026-12-06")
        let january = AnalyticsPeriod.containing(try #require(DayNumber.of("2027-01-15")), span: .month)
        #expect(DayNumber.text(january.shifted(-1).from) == "2026-12-01")
        #expect(DayNumber.text(january.shifted(-13).to) == "2025-12-31")
    }

    @Test("сегодня — по Ташкенту: 20:00Z уже следующий день, 18:30Z ещё этот")
    func todayInTashkent() throws {
        let iso = ISO8601DateFormatter()
        let afterMidnight = try #require(iso.date(from: "2026-11-30T20:00:00Z"))
        let beforeMidnight = try #require(iso.date(from: "2026-11-30T18:30:00Z"))
        #expect(DayNumber.text(DayNumber.today(at: afterMidnight)) == "2026-12-01")
        #expect(DayNumber.text(DayNumber.today(at: beforeMidnight)) == "2026-11-30")
    }

    @Test("среднее — от первой записи: год — с августа, первый месяц — с дня первой записи")
    func averageFromFirstRecord() throws {
        let (book, today) = try Self.book()
        guard case let .data(_, year, _, _, _) = Self.page(book, .expense, .year, at: today, today: today).content else {
            Issue.record("год пуст")
            return
        }
        // 2 808 500 сум за август–октябрь — 3 месяца
        #expect(year.average == "В среднем 936\u{00A0}167\u{00A0}сум в месяц")
        let august = try #require(DayNumber.of("2026-08-10"))
        guard case let .data(_, days, _, _, _) = Self.page(book, .expense, .month, at: august, today: today).content else {
            Issue.record("август пуст")
            return
        }
        // 350 000 сум с 3 по 31 августа — 29 дней
        #expect(days.average == "В среднем 12\u{00A0}069\u{00A0}сум в день")
    }

    @Test("неделя и год идущие: расходы — с теми же днями до них, доходы — с целыми")
    func ongoingWeekAndYear() throws {
        let (book, today) = try Self.book()
        let week = AnalyticsFrame(period: .containing(today, span: .week), today: today, firstDay: book.firstDay, kind: .expense)
        // 2026-10-14 — среда: с понедельника по среду прошлой недели
        #expect(week.compared.map { DayNumber.text($0.from) } == "2026-10-05")
        #expect(week.compared.map { DayNumber.text($0.to) } == "2026-10-07")
        let income = AnalyticsFrame(period: .containing(today, span: .week), today: today, firstDay: book.firstDay, kind: .income)
        #expect(income.compared?.isWhole == true)
        // Год: записи с августа 2026, раньше сравнивать не с чем
        let year = AnalyticsReport.make(book, kind: .expense, period: .containing(today, span: .year), today: today)
        #expect(year.frame.compared == nil)
        #expect(year.frame.canGoBack == false)
        #expect(year.buckets.count == 12)
        #expect(year.buckets.map(\.amountMinor).reduce(0, +) == year.totalMinor)
        #expect(year.buckets[9].amountMinor == 141_850_000)
        #expect(year.totalMinor == 35_000_000 + 104_000_000 + 141_850_000)
    }

    @Test("шкала столбиков — по самому высокому столбику показанного периода, не прошлого")
    func scaleOfThePeriodShown() throws {
        let (book, today) = try Self.book()
        for span in [AnalyticsSpan.week, .month, .year] {
            for back in 0..<4 {
                let period = AnalyticsPeriod.containing(today, span: span).shifted(-back)
                let report = AnalyticsReport.make(book, kind: .expense, period: period, today: today)
                #expect(report.scaleMinor == (report.buckets.map(\.amountMinor).max() ?? 0), "\(span) −\(back)")
            }
        }
    }

    @Test("слова досок: итог, сравнение, вывод, легенда, доллары")
    func words() throws {
        let (book, today) = try Self.book()
        let october = Self.page(book, .expense, .month, at: today, today: today)
        #expect(october.stepper == .init(title: "Октябрь 2026", canGoBack: true, canGoForward: false))
        guard case let .data(hero, chart, legend, rows, footnote) = october.content else {
            Issue.record("октябрь пуст")
            return
        }
        #expect(hero.label == "Расходы · 1–\u{2060}14\u{00A0}октября")
        #expect(hero.amount == "≈\u{00A0}1\u{00A0}418\u{00A0}500")
        #expect(hero.compare == "↑ 122% к 1–\u{2060}14\u{00A0}сентября · на 778\u{00A0}500\u{00A0}сум больше")
        #expect(hero.insight == "Кафе: на 183\u{00A0}500\u{00A0}сум больше, чем за 1–\u{2060}14\u{00A0}сентября")
        #expect(legend == "было за 1–\u{2060}14\u{00A0}сентября")
        #expect(rows.map(\.meta) == ["↑ 12%", "новое", "↑ 153%", "↑ 175%"])
        #expect(rows.first?.spoken == "Продукты: 560\u{00A0}000\u{00A0}сум, 40% расходов, на 12% больше, чем за 1–\u{2060}14\u{00A0}сентября")
        #expect(footnote == "Доллары пересчитаны по курсу ЦБ: 1 USD = 12\u{00A0}850\u{00A0}сум.")
        #expect(chart.bars.count == 31)
        #expect(chart.title == "По дням")

        guard case let .data(income, _, _, incomeRows, _) = Self.page(book, .income, .month, at: today, today: today).content else {
            Issue.record("доходы пусты")
            return
        }
        #expect(income.compare == "За весь сентябрь — 13\u{00A0}500\u{00A0}000\u{00A0}сум")
        #expect(incomeRows.map(\.meta) == ["↑ 157%", "пока нет"])

        let august = Self.page(book, .expense, .month, at: try #require(DayNumber.of("2026-08-10")), today: today)
        guard case let .data(first, _, _, _, _) = august.content else {
            Issue.record("август пуст")
            return
        }
        #expect(first.label == "Расходы · август")
        #expect(first.compare == "Первый месяц учёта — сравнивать пока не с чем")
        #expect(first.insight == "Больше всего — «Продукты»: 86% расходов")
        #expect(august.stepper.canGoBack == false)
    }

    @Test("«Все N категорий» под первыми тремя строками (#814)")
    func allCategories() {
        #expect(AnalyticsCategories.folded == 3)
        #expect(AnalyticsWords.allCategories(4) == "Все 4 категории")
        #expect(AnalyticsWords.allCategories(5) == "Все 5 категорий")
        #expect(AnalyticsWords.allCategories(12) == "Все 12 категорий")
        #expect(AnalyticsWords.allCategories(21) == "Все 21 категория")
        #expect(AnalyticsWords.allCategories(22) == "Все 22 категории")
    }

    @Test("первые дни и пустой месяц: «выводы через 3 дня, сравнение в ноябре», «Записать доход»")
    func firstDaysAndEmpty() throws {
        let (book, today) = try Self.book("the first days")
        guard case let .data(hero, _, legend, rows, _) = Self.page(book, .expense, .month, at: today, today: today).content else {
            Issue.record("пусто")
            return
        }
        #expect(hero.compare == nil)
        #expect(hero.insight == "Пока записи за 4 дня — выводы через 3 дня, сравнение в ноябре")
        #expect(legend == nil)
        // A hidden category counts, as on the server; dollars without a rate stay out
        #expect(rows.map(\.name) == ["Продукты", "Старое", "Кафе"])
        #expect(rows.map(\.meta) == ["63%", "20%", "17%"])
        let income = Self.page(book, .income, .month, at: today, today: today)
        #expect(income.content == .empty(
            title: "В октябре пока нет доходов", text: "Запишите первый доход — он появится здесь сразу.",
            action: "Записать доход"
        ))
        #expect(income.stepper.canGoBack == false)
    }

    @Test("категория: доля, число, среднее, сравнение и операции по дням")
    func category() throws {
        let (book, today) = try Self.book()
        let report = AnalyticsReport.make(book, kind: .expense, period: .containing(today, span: .month), today: today)
        let cafe = try #require(AnalyticsCategoryPage.make(book, report: report, key: "cat-cafe"))
        #expect(cafe.name == "Кафе")
        #expect(cafe.details == "21% расходов · 4 операции · в среднем 75\u{00A0}875\u{00A0}сум")
        #expect(cafe.compare == "↑ 153% к 1–\u{2060}14\u{00A0}сентября · на 183\u{00A0}500\u{00A0}сум больше")
        #expect(cafe.days.map(\.title) == [
            "Сегодня, 14\u{00A0}октября", "Понедельник, 12\u{00A0}октября", "Пятница, 9\u{00A0}октября",
            "Пятница, 2\u{00A0}октября",
        ])
        #expect(cafe.days.flatMap(\.lines).map(\.id) == ["o7", "o6", "o5", "o4"])
        #expect(cafe.days[1].total == "\u{2212}128\u{00A0}500\u{00A0}сум")
        #expect(cafe.chart.bars.map(\.amountMinor).reduce(0, +) == 30_350_000)
    }

    @Test("обзор (#933): пришло, ушло, осталось, сравнение, по месяцам")
    func overview() throws {
        let (book, today) = try Self.book()
        let period = AnalyticsPeriod.containing(today, span: .month)
        let expenses = AnalyticsReport.make(book, kind: .expense, period: period, today: today)
        let income = AnalyticsReport.make(book, kind: .income, period: period, today: today)
        let overview = AnalyticsOverview.make(book, expenses: expenses, income: income)
        let summary = try #require(overview.summary)
        #expect(summary.label == "1–\u{2060}14\u{00A0}октября")
        #expect(summary.income == "≈\u{00A0}3\u{00A0}855\u{00A0}000")
        #expect(summary.expense == "≈\u{00A0}1\u{00A0}418\u{00A0}500")
        #expect(summary.netTitle == "Осталось")
        #expect(summary.net == "≈\u{00A0}2\u{00A0}436\u{00A0}500")
        #expect(summary.netShare == "63% пришедшего")
        #expect(summary.incomeNote == "В сентябре — 13\u{00A0}500\u{00A0}000\u{00A0}сум")
        #expect(summary.compare == "Ушло на 122% больше, чем за 1–\u{2060}14\u{00A0}сентября")
        let history = try #require(overview.history)
        #expect(history.title == "По месяцам")
        #expect(history.columns.map(\.label) == ["Авг", "Сен", "Окт"])
        #expect(history.columns.map(\.isSelected) == [false, false, true])
        #expect(history.columns.map(\.incomeMinor) == [1_000_000_000, 1_350_000_000, 385_500_000])
        #expect(history.columns.map(\.expenseMinor) == [35_000_000, 104_000_000, 141_850_000])
        #expect(history.scaleMinor == 1_350_000_000)
        #expect(history.columns[1].spoken == "Сентябрь: пришло 13\u{00A0}500\u{00A0}000\u{00A0}сум, ушло 1\u{00A0}040\u{00A0}000\u{00A0}сум")

        // The first month: nothing before it to set beside it — one column, no chart
        let august = AnalyticsPeriod.containing(try #require(DayNumber.of("2026-08-10")), span: .month)
        let first = AnalyticsOverview.make(
            book,
            expenses: AnalyticsReport.make(book, kind: .expense, period: august, today: today),
            income: AnalyticsReport.make(book, kind: .income, period: august, today: today)
        )
        #expect(first.summary?.compare == nil)
        #expect(first.summary?.incomeNote == nil)
        #expect(first.history?.columns.first?.isSelected == true)

        // A period long before: the columns end six later, from the first record on
        let weeks = AnalyticsOverview.history(
            book, frame: AnalyticsFrame(period: .containing(today, span: .week), today: today, firstDay: book.firstDay, kind: .expense)
        )
        #expect(weeks?.columns.count == AnalyticsOverview.historyCount)
        #expect(weeks?.title == "По неделям")
        #expect(weeks?.columns.last?.isSelected == true)
    }

    @Test("обзор: пустой период — без итога, с подсказкой")
    func overviewEmpty() throws {
        let (book, today) = try Self.book("the first days")
        let september = AnalyticsPeriod.containing(today, span: .month).shifted(-1)
        let overview = AnalyticsOverview.make(
            book,
            expenses: AnalyticsReport.make(book, kind: .expense, period: september, today: today),
            income: AnalyticsReport.make(book, kind: .income, period: september, today: today)
        )
        #expect(overview.summary == nil)
        #expect(overview.empty == .init(title: "В сентябре записей не было", text: "Выберите другой период стрелками.", action: nil))
    }

    @Test("модель: копия читается вне main и один раз; пришло и ушло на одной странице; шаги до первой записи")
    func model() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded([
            CopyFixtures.record("rec-1", seq: 0, date: "2026-11-20"),
            CopyFixtures.record("rec-2", seq: 0, amountMinor: 900_000_000, type: .income, categoryId: CopyFixtures.salary, date: "2026-12-01"),
        ])
        let probe = OffMainProbe()
        let moment = try #require(ISO8601DateFormatter().date(from: "2026-12-04T07:00:00Z"))
        let analytics = AnalyticsModel(copy: harness.copy, now: { moment }, probe: probe)
        await analytics.reload()
        await analytics.reload()
        #expect(analytics.books == 1)
        guard case let .ready(overview) = analytics.state else {
            Issue.record("не прочиталось: \(analytics.state)")
            return
        }
        // December: only income — the summary shows it, «На что ушло» is empty
        #expect(overview.stepper.title == "Декабрь 2026")
        #expect(overview.summary?.income == "9\u{00A0}000\u{00A0}000")
        #expect(overview.summary?.expense == "0")
        #expect(overview.summary?.netTitle == "Осталось")
        #expect(overview.expenses.content == .empty(
            title: "В декабре пока нет расходов",
            text: "Запишите первую трату — аналитика появится сразу.",
            action: "Записать трату"
        ))
        #expect(overview.history?.columns.map(\.label) == ["Ноя", "Дек"])

        await analytics.step(-1)
        guard case let .ready(november) = analytics.state, let summary = november.summary else {
            Issue.record("ноябрь пуст")
            return
        }
        #expect(summary.expense == "25\u{00A0}000")
        #expect(summary.netTitle == "Ушло больше, чем пришло")
        #expect(november.history?.columns.map(\.isSelected) == [true, false])
        await analytics.step(-1)
        #expect(analytics.period.map { DayNumber.text($0.from) } == "2026-11-01")

        await analytics.open()
        #expect(analytics.period == nil)
        let salary = await analytics.category(CopyFixtures.salary, kind: .income)
        #expect(salary?.days.flatMap(\.lines).map(\.id) == ["rec-2"])
        #expect(await analytics.category(CopyFixtures.salary, kind: .expense) == nil)

        // A column of «По месяцам» opens its month
        await analytics.show(period: .month(year: 2026, month: 11))
        #expect(analytics.period.map { DayNumber.text($0.from) } == "2026-11-01")
        await analytics.open()

        await analytics.show(span: .year)
        guard case let .ready(year) = analytics.state else { return }
        #expect(year.stepper.title == "2026")

        // An edit waiting in the queue, without a connection: the sums take it at once
        try await harness.copy.edit("rec-2", [.amountMinor: .int(1_000_000_000)])
        await analytics.reload()
        #expect(analytics.books == 2)
        guard case let .ready(edited) = analytics.state else {
            Issue.record("год пуст после правки")
            return
        }
        #expect(edited.summary?.income == "10\u{00A0}000\u{00A0}000")
        #expect(probe.onMain == 0)
    }

    @Test("рост втрое и больше — «в N раз», а не «↑ 1442%» (#970)")
    func times() {
        #expect(AnalyticsWords.arrow(up: true, 1442) == "↑ в 15 раз")
        #expect(AnalyticsWords.arrow(up: true, 250) == "↑ в 3,5 раза")
        #expect(AnalyticsWords.arrow(up: true, 199) == "↑ 199%")
        #expect(AnalyticsWords.arrow(up: false, 80) == "↓ 80%")
        #expect(AnalyticsWords.times(2100) == "в 22 раза")
        #expect(AnalyticsWords.times(2000) == "в 21 раз")
        #expect(AnalyticsWords.times(1100) == "в 12 раз")
    }
}
