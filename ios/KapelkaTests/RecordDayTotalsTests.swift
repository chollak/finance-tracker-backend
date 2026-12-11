import Foundation
import Testing
@testable import Kapelka

/// The day's total in the header of «Записи» (FT-254; #508): as the Mini App's history (`buildRecordDays` with
/// `dayTotals`, `netInUzs` and `formatNetMinor` in `webapp/src/entities/transaction/lib`) — all the records of the day,
/// «проверить» ones too, income adds, expenses subtract, summed in tiyins and rounded once; dollars at the rate, each
/// rounded to whole сум, with «≈» before the total (board «История»); without a rate a day with dollars has no total.
/// The last loaded day waits for the next page (`lastDayComplete`).
@Suite("Записи: итог дня")
struct RecordDayTotalsTests {
    /// 2026-10-29 14:32:05 in Tashkent.
    private static let now = TestClock().now
    /// 12 600 сум for a dollar, as the fake server's `usdRate`.
    private static let rate = 1_260_000

    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tashkent")!
        return calendar
    }

    private func record(
        _ id: String,
        date: String = "2026-10-29",
        type: String = "expense",
        amountMinor: Int,
        currency: String = "UZS",
        needsReview: Bool = false
    ) throws -> Record {
        let json = RecordsReply.record(
            id: id, date: date, type: type, amountMinor: amountMinor, currency: currency, needsReview: needsReview
        )
        return try JSONDecoder().decode(Record.self, from: Data(json.utf8))
    }

    private func days(_ records: [Record], lastDayComplete: Bool = true, usdRateMinor: Int? = rate) -> [RecordDay] {
        RecordDays.days(
            records, accountNames: [:], now: Self.now, calendar: calendar, lastDayComplete: lastDayComplete,
            usdRateMinor: usdRateMinor
        )
    }

    private func headers(_ records: [Record], lastDayComplete: Bool = true) -> [String] {
        days(records, lastDayComplete: lastDayComplete).map(\.header)
    }

    @Test("траты и доходы дня — отдельно, в сумах со знаком (аудит UI/UX: «+» зарплаты читался как доход дня)")
    func netOfDay() throws {
        let list = try headers([
            record("coffee", amountMinor: 2_500_000),
            record("taxi", amountMinor: 1_800_000),
            record("salary", date: "2026-10-28", type: "income", amountMinor: 1_200_000_000),
            record("bread", date: "2026-10-28", amountMinor: 500_000),
        ])

        #expect(list == [
            "Сегодня, 29 октября · \u{2212}43\u{00A0}000\u{00A0}сум",
            "Вчера, 28 октября · \u{2212}5\u{00A0}000\u{00A0}сум · +12\u{00A0}000\u{00A0}000\u{00A0}сум",
        ])
    }

    @Test("записи «проверить» в итоге тоже — как в истории Mini App")
    func flaggedCount() throws {
        let list = try days([
            record("sure", amountMinor: 2_500_000),
            record("unsure", amountMinor: 10_000_000, needsReview: true),
        ])

        #expect(list.map(\.total?.text) == ["\u{2212}125\u{00A0}000\u{00A0}сум"])
    }

    @Test("доллары — по курсу в сумах, каждый округлён до сума; перед итогом «≈», как в Mini App")
    func dollarsAtTheRate() throws {
        let list = try headers([
            record("lunch", amountMinor: 12_000_000),
            record("headphones", amountMinor: 5_500, currency: "USD"),
            record("refund", type: "income", amountMinor: 4_300, currency: "USD"),
            record("app", date: "2026-10-28", amountMinor: 999, currency: "USD"),
        ])

        // −120 000 − 55 × 12 600 = −813 000; 43 × 12 600 = 541 800; 9,99 × 12 600 = 125 874
        #expect(list == [
            "Сегодня, 29 октября · ≈\u{00A0}\u{2212}813\u{00A0}000\u{00A0}сум · ≈\u{00A0}+541\u{00A0}800\u{00A0}сум",
            "Вчера, 28 октября · ≈\u{00A0}\u{2212}125\u{00A0}874\u{00A0}сум",
        ])
    }

    @Test("курса нет — у дня с долларами итога нет, у дня в сумах есть")
    func dollarsWithoutRate() throws {
        let list = try days([
            record("lunch", amountMinor: 12_000_000),
            record("app", amountMinor: 999, currency: "USD"),
            record("bread", date: "2026-10-28", amountMinor: 500_000),
        ], usdRateMinor: nil)

        #expect(list.map(\.total?.text) == [nil, "\u{2212}5\u{00A0}000\u{00A0}сум"])
        #expect(list.map(\.header) == ["Сегодня, 29 октября", "Вчера, 28 октября · \u{2212}5\u{00A0}000\u{00A0}сум"])
    }

    @Test("каждая долларовая запись округляется до сума отдельно — как usdToUzsMinor в netInUzs у Mini App")
    func roundsEachDollar() throws {
        // 0,01 $ × 12 650,50 = 126,505 сум → 127 each, three — 381; the sum rounded once would give 380
        let list = try RecordDays.days(
            [
                record("a", amountMinor: 1, currency: "USD"),
                record("b", amountMinor: 1, currency: "USD"),
                record("c", amountMinor: 1, currency: "USD"),
            ],
            accountNames: [:], now: Self.now, calendar: calendar, lastDayComplete: true, usdRateMinor: 1_265_050
        )

        #expect(list.map(\.total?.text) == ["≈\u{00A0}\u{2212}381\u{00A0}сум"])
    }

    @Test("сумы складываются в тийинах и округляются один раз — как formatMinor у Mini App")
    func roundsOnce() throws {
        // 25 000,50 + 25 000,50 = 50 001 сум; each rounded first would give 50 002
        let list = try days([
            record("a", amountMinor: 2_500_050),
            record("b", amountMinor: 2_500_050),
        ])

        #expect(list.map(\.total?.text) == ["\u{2212}50\u{00A0}001\u{00A0}сум"])
    }

    @Test("день только с доходом — зелёный «+»; с тратами — обычным цветом")
    func incomeIsGreen() throws {
        let list = try days([
            record("salary", type: "income", amountMinor: 1_000_000_000),
            record("bread", date: "2026-10-28", amountMinor: 500_000),
            record("tip", date: "2026-10-28", type: "income", amountMinor: 100_000),
        ])

        #expect(list.map(\.total) == [
            DayTotal(text: "+10\u{00A0}000\u{00A0}000\u{00A0}сум", isIncome: true),
            DayTotal(text: "\u{2212}5\u{00A0}000\u{00A0}сум · +1\u{00A0}000\u{00A0}сум", isIncome: false),
        ])
    }

    @Test("траты и доходы поровну — обе части, не «0 сум»; записи по нулям — «0 сум»")
    func zero() throws {
        let list = try days([
            record("in", type: "income", amountMinor: 2_500_000),
            record("out", amountMinor: 2_500_000),
            record("free", date: "2026-10-28", amountMinor: 0),
        ])

        #expect(list.map(\.total) == [
            DayTotal(text: "\u{2212}25\u{00A0}000\u{00A0}сум · +25\u{00A0}000\u{00A0}сум", isIncome: false),
            DayTotal(text: "0\u{00A0}сум", isIncome: false),
        ])
    }

    @Test("последний день загруженных страниц — без итога, пока не пришла следующая; остальные — с итогом")
    func lastDayWaitsForNextPage() throws {
        let records = try [
            record("a", amountMinor: 2_500_000),
            record("b", date: "2026-10-28", amountMinor: 500_000),
        ]

        #expect(days(records, lastDayComplete: false).map(\.total?.text) == ["\u{2212}25\u{00A0}000\u{00A0}сум", nil])
        #expect(headers(records, lastDayComplete: false) == [
            "Сегодня, 29 октября · \u{2212}25\u{00A0}000\u{00A0}сум", "Вчера, 28 октября",
        ])
        #expect(days(Array(records.prefix(1)), lastDayComplete: false).map(\.total?.text) == [nil])
        #expect(days(records, lastDayComplete: true).map(\.total?.text) == [
            "\u{2212}25\u{00A0}000\u{00A0}сум", "\u{2212}5\u{00A0}000\u{00A0}сум",
        ])
    }

    @Test("день на стыке страниц — один итог за все его записи")
    func dayAcrossPages() throws {
        let firstPage = try [record("a", amountMinor: 2_500_000), record("b", date: "2026-10-28", amountMinor: 500_000)]
        let nextPage = try [record("c", date: "2026-10-28", amountMinor: 1_000_000)]

        #expect(days(firstPage + nextPage).map(\.total?.text) == [
            "\u{2212}25\u{00A0}000\u{00A0}сум", "\u{2212}15\u{00A0}000\u{00A0}сум",
        ])
    }

    @Test("заголовок дня: потрачено без «сум», доход — только в день одного дохода (#953)")
    func headline() {
        let nbsp = "\u{00A0}"
        let minus = "\u{2212}"
        #expect(DayTotal(text: "\(minus)1\(nbsp)993\(nbsp)440\(nbsp)сум · +1\(nbsp)867\(nbsp)945\(nbsp)сум", isIncome: false)
            .headline == "\(minus)1\(nbsp)993\(nbsp)440")
        #expect(DayTotal(text: "+16\(nbsp)295\(nbsp)000\(nbsp)сум", isIncome: true).headline == "+16\(nbsp)295\(nbsp)000")
        #expect(DayTotal(text: "≈\(nbsp)\(minus)14\(nbsp)317\(nbsp)481\(nbsp)сум · ≈\(nbsp)+2\(nbsp)095\(nbsp)202\(nbsp)сум", isIncome: false)
            .headline == "≈\(nbsp)\(minus)14\(nbsp)317\(nbsp)481")
        #expect(DayTotal(text: "0\(nbsp)сум", isIncome: false).headline == "0")
    }

    @Test("заголовок дня: день недели коротко, «Сегодня» и «Вчера» как есть (#953)")
    func shortTitle() {
        func day(_ title: String) -> RecordDay { RecordDay(id: "2026-12-03", title: title, total: nil, rows: []) }
        #expect(day("Четверг, 3 декабря").shortTitle == "Чт, 3 декабря")
        #expect(day("Воскресенье, 29 ноября 2025").shortTitle == "Вс, 29 ноября 2025")
        #expect(day("Сегодня, 11 декабря").shortTitle == "Сегодня, 11 декабря")
        #expect(day("Вчера, 10 декабря").shortTitle == "Вчера, 10 декабря")
    }
}
