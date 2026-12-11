import Foundation

/// One row of «Записи» (FT-220).
struct RecordRow: Identifiable, Equatable, Sendable {
    let id: String
    /// The note, else the merchant, else the category. Only «the note, else the merchant» is shared with the server's
    /// summary («Кофе · 25 000 сум» on «Записать») and the Mini App's caption; the Mini App's row title is the category.
    let title: String
    /// «Кафе · Карта»: the category and the account's name; without the account when the list of accounts does not
    /// name it. The category is left out when it is the title already.
    let details: String
    /// «−25 000 сум», «+1 200,50 USD».
    let amount: String
    /// Income is green with «+».
    let isIncome: Bool
    /// «Проверить»: the server was unsure and waits for a correction; a category chosen by hand on the phone clears it
    /// (#657).
    let needsReview: Bool
    /// The row as Pastel draws it (#499): the category's circle and name, «заметка · счёт», the amount.
    let line: RecordLine
}

/// A day's net in сум: «−210 400 сум», «≈ +16 118 000 сум» when dollars were converted at the rate.
struct DayTotal: Equatable, Sendable {
    let text: String
    /// Above zero: green with «+», as in the Mini App's history and as income is everywhere («Пастель»).
    let isIncome: Bool

    /// What the day's header shows (#953): the spending alone and without «сум» — «−1 993 440», «≈ −14 317 481»; a day
    /// of income alone — its income, «+16 295 000». The income of a day with spending is green in its rows; `text`, with
    /// both, is read out.
    var headline: String {
        let first = text.components(separatedBy: " · ").first ?? text
        return first.replacingOccurrences(of: "\u{00A0}сум", with: "")
    }
}

/// The records of one day, under «Сегодня, 14 октября» or «Понедельник, 12 октября».
struct RecordDay: Identifiable, Equatable, Sendable {
    /// The day, `YYYY-MM-DD`.
    let id: String
    let title: String
    /// The day's net, as the Mini App's history sums it (FT-254, #508). `nil` for the last loaded day while the next
    /// page may go on with it, and for a day with dollars while there is no rate.
    let total: DayTotal?
    let rows: [RecordRow]

    /// «Чт, 3 декабря» for «Четверг, 3 декабря» (#953): the header holds the day and its spending on one line.
    /// «Сегодня» and «Вчера» stay.
    var shortTitle: String {
        for (long, short) in Self.shortWeekdays where title.hasPrefix(long + ",") {
            return short + title.dropFirst(long.count)
        }
        return title
    }

    private static let shortWeekdays = [
        ("Понедельник", "Пн"), ("Вторник", "Вт"), ("Среда", "Ср"), ("Четверг", "Чт"), ("Пятница", "Пт"),
        ("Суббота", "Сб"), ("Воскресенье", "Вс"),
    ]

    /// «Сегодня, 14 октября · −210 400 сум».
    var header: String {
        [title, total?.text].compactMap { $0 }.joined(separator: " · ")
    }
}

/// A record of the history with its day `YYYY-MM-DD` and its row.
struct DayItem: Sendable {
    let record: Record
    let day: String
    let row: RecordRow
}

/// The history by day, in the server's order — newest first. Pages are joined before grouping, so a day the next page
/// goes on stays one section.
enum RecordDays {
    /// `lastDayComplete`: no page follows the loaded ones. Until then the last day may go on there, and its total
    /// waits — as `lastDayComplete` of the Mini App's history (`recordDays.ts`). `usdRateMinor`: the rate in effect,
    /// сум×100 for a dollar, from the copy (`UsdRate.effectiveMinor`); `nil` — none yet.
    static func days(
        _ records: [Record],
        accountNames: [String: String],
        now: Date,
        calendar: Calendar,
        lastDayComplete: Bool,
        usdRateMinor: Int?
    ) -> [RecordDay] {
        grouped(
            records.map { item(for: $0, accountNames: accountNames, calendar: calendar) },
            now: now, calendar: calendar, lastDayComplete: lastDayComplete, usdRateMinor: usdRateMinor
        )
    }

    /// A record with its day and its row, worked out once when the copy is read (#658): a search only picks them.
    static func item(for record: Record, accountNames: [String: String], calendar: Calendar) -> DayItem {
        DayItem(record: record, day: day(of: record, calendar: calendar), row: row(for: record, accountNames: accountNames))
    }

    /// The items by day in their order, each day with its net.
    static func grouped(
        _ items: [DayItem],
        now: Date,
        calendar: Calendar,
        lastDayComplete: Bool,
        usdRateMinor: Int?
    ) -> [RecordDay] {
        let titles = DayTitles(now: now, calendar: calendar)
        var order: [String] = []
        var itemsOfDay: [String: [DayItem]] = [:]
        for item in items {
            if itemsOfDay[item.day] == nil {
                order.append(item.day)
            }
            itemsOfDay[item.day, default: []].append(item)
        }
        return order.enumerated().map { index, day in
            let ofDay = itemsOfDay[day] ?? []
            let complete = index < order.count - 1 || lastDayComplete
            return RecordDay(
                id: day,
                title: titles.title(of: day),
                total: complete ? total(of: ofDay.map(\.record), usdRateMinor: usdRateMinor) : nil,
                rows: ofDay.map(\.row)
            )
        }
    }

    /// The day's spending and income in сум apart (UX audit 2026-12-06: the net «+12 778 000 сум» of a salary day read
    /// as the day's income): «−210 400 сум», «−5 000 сум · +12 000 000 сум»; each part with «≈» when dollars were
    /// converted at the rate, each dollar rounded to whole сум as the server's totals are. All the records, «проверить»
    /// ones too. Dollars without a rate — no total. Green only for a day of income alone.
    static func total(of records: [Record], usdRateMinor: Int?) -> DayTotal? {
        var spent = 0
        var earned = 0
        var spentConverted = false
        var earnedConverted = false
        for record in records {
            var minor = record.amountMinor
            let isDollar = record.currency == "USD"
            if isDollar {
                guard let rate = usdRateMinor else { return nil }
                minor = MoneyBook.uzsMinor(usdMinor: minor, rateMinor: rate)
            }
            if record.type == .income {
                earned += minor
                earnedConverted = earnedConverted || isDollar
            } else {
                spent += minor
                spentConverted = spentConverted || isDollar
            }
        }
        func part(_ minor: Int, converted: Bool) -> String {
            let sum = MoneyText.format(minor: minor, currency: "UZS", sign: .always)
            return converted ? "≈" + MoneyText.nonBreakingSpace + sum : sum
        }
        var parts: [String] = []
        if spent != 0 { parts.append(part(-spent, converted: spentConverted)) }
        if earned != 0 { parts.append(part(earned, converted: earnedConverted)) }
        guard !parts.isEmpty else { return DayTotal(text: MoneyText.format(minor: 0, currency: "UZS"), isIncome: false) }
        return DayTotal(text: parts.joined(separator: " · "), isIncome: spent == 0)
    }

    /// The net of the records each currency apart and as it is — сумы first, then dollars, not at a rate (decision
    /// 2026-10-31): the line under the filters (`RecordsFilters.summary`).
    static func totals(of records: [Record]) -> [DayTotal] {
        var currencies: [String] = []
        var net: [String: Int] = [:]
        for record in records {
            if net[record.currency] == nil {
                currencies.append(record.currency)
            }
            net[record.currency, default: 0] += record.type == .income ? record.amountMinor : -record.amountMinor
        }
        let sumFirst = currencies.filter { $0 == "UZS" } + currencies.filter { $0 != "UZS" }
        return sumFirst.map { currency in
            let minor = net[currency] ?? 0
            return DayTotal(text: MoneyText.format(minor: minor, currency: currency, sign: .always), isIncome: minor > 0)
        }
    }

    /// The record's day: `date` as it is; a record saved before FT-100 keeps a full moment there — its day on the
    /// phone's calendar, as the Mini App counts it.
    static func day(of record: Record, calendar: Calendar) -> String {
        guard record.date.contains("T"), let moment = Moment.parse(record.date) else {
            return String(record.date.prefix(10))
        }
        let parts = calendar.dateComponents([.year, .month, .day], from: moment)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// «Сегодня, 14 октября», «Понедельник, 12 октября» for a day `YYYY-MM-DD`: the record card's date (#653).
    static func title(ofDay day: String, now: Date, calendar: Calendar) -> String {
        DayTitles(now: now, calendar: calendar).title(of: day)
    }

    /// The row's title: the note, else the merchant, else the category.
    static func title(of record: Record) -> String {
        note(of: record) ?? (record.category.isEmpty ? nil : record.category) ?? "Без заметки"
    }

    private static func note(of record: Record) -> String? {
        [record.description, record.merchant ?? ""]
            .lazy
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty }
    }

    private static func row(for record: Record, accountNames: [String: String]) -> RecordRow {
        let note = note(of: record)
        let account = record.accountId.flatMap { accountNames[$0] }
        let category = record.category.isEmpty ? nil : record.category
        return RecordRow(
            id: record.id,
            title: title(of: record),
            details: [note == nil ? nil : category, account].compactMap { $0 }.joined(separator: " · "),
            amount: MoneyText.signed(record),
            isIncome: record.type == .income,
            needsReview: record.needsReview,
            line: RecordLine(record: record, accountName: account)
        )
    }
}

/// As the board «История» and the Mini App's history (`dayGroupLabel` with `withDate`): «Сегодня, 14 октября»,
/// «Вчера, 13 октября», «Понедельник, 12 октября»; another year than today's — with it: «Среда, 29 октября 2025».
private struct DayTitles {
    /// `WEEKDAYS_LONG` of the Mini App, by `Calendar`'s weekday (1 — Sunday). The formatter's «EEEE» is lowercase.
    private static let weekdays = ["Воскресенье", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота"]

    let today: String
    let yesterday: String
    let year: Int
    let calendar: Calendar
    let sameYear: DateFormatter
    let otherYear: DateFormatter

    init(now: Date, calendar: Calendar) {
        self.calendar = calendar
        today = Self.key(now, calendar)
        yesterday = calendar.date(byAdding: .day, value: -1, to: now).map { Self.key($0, calendar) } ?? ""
        year = calendar.component(.year, from: now)
        sameYear = RussianDate.formatter("d MMMM", calendar)
        otherYear = RussianDate.formatter("d MMMM y", calendar)
    }

    func title(of day: String) -> String {
        guard let date = Self.date(of: day, calendar) else { return day }
        let dated = calendar.component(.year, from: date) == year ? sameYear.string(from: date) : otherYear.string(from: date)
        let lead = switch day {
        case today: "Сегодня"
        case yesterday: "Вчера"
        default: Self.weekdays[(calendar.component(.weekday, from: date) - 1) % 7]
        }
        return "\(lead), \(dated)"
    }

    private static func key(_ date: Date, _ calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// Noon of the day: no clock change moves it to another date.
    private static func date(of day: String, _ calendar: Calendar) -> Date? {
        let numbers = day.split(separator: "-").compactMap { Int($0) }
        guard numbers.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: numbers[0], month: numbers[1], day: numbers[2], hour: 12))
    }
}

/// Dates in Russian on the given calendar's clock.
enum RussianDate {
    /// A fixed pattern, not a template: the template adds «г.» after the year. «MMMM» in a pattern is the genitive —
    /// «27 октября».
    static func formatter(_ pattern: String, _ calendar: Calendar) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "ru_RU")
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.dateFormat = pattern
        return formatter
    }
}

/// The server's ISO moments, with or without the milliseconds.
private enum Moment {
    static func parse(_ text: String) -> Date? {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return withFraction.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }
}
