import Foundation

/// A day as a whole number of days since 1970-01-01 (#656): the periods of analytics are added, compared and stepped
/// without calendars or zones — the record's day `YYYY-MM-DD` is already Tashkent's. Integer arithmetic of the proleptic
/// Gregorian calendar (H. Hinnant, «chrono-compatible low-level date algorithms»).
enum DayNumber {
    /// The day of `YYYY-MM-DD…` — records of before FT-100 keep a full moment, their first ten characters count. Reads
    /// the bytes: it runs for every record of the history.
    static func of(_ text: some StringProtocol) -> Int? {
        var digits = [Int](repeating: 0, count: 8)
        var count = 0
        var position = 0
        for byte in text.utf8 {
            if position == 10 { break }
            if position == 4 || position == 7 {
                guard byte == UInt8(ascii: "-") else { return nil }
            } else {
                guard byte >= UInt8(ascii: "0"), byte <= UInt8(ascii: "9") else { return nil }
                digits[count] = Int(byte - UInt8(ascii: "0"))
                count += 1
            }
            position += 1
        }
        guard count == 8 else { return nil }
        let year = digits[0] * 1000 + digits[1] * 100 + digits[2] * 10 + digits[3]
        let month = digits[4] * 10 + digits[5]
        let day = digits[6] * 10 + digits[7]
        guard (1...12).contains(month), (1...daysIn(year: year, month: month)).contains(day) else { return nil }
        return from(year: year, month: month, day: day)
    }

    static func from(year: Int, month: Int, day: Int) -> Int {
        let y = month <= 2 ? year - 1 : year
        let era = (y >= 0 ? y : y - 399) / 400
        let yearOfEra = y - era * 400
        let dayOfYear = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1
        let dayOfEra = yearOfEra * 365 + yearOfEra / 4 - yearOfEra / 100 + dayOfYear
        return era * 146_097 + dayOfEra - 719_468
    }

    static func parts(_ number: Int) -> (year: Int, month: Int, day: Int) {
        let z = number + 719_468
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let dayOfEra = z - era * 146_097
        let yearOfEra = (dayOfEra - dayOfEra / 1460 + dayOfEra / 36524 - dayOfEra / 146_096) / 365
        let dayOfYear = dayOfEra - (365 * yearOfEra + yearOfEra / 4 - yearOfEra / 100)
        let mp = (5 * dayOfYear + 2) / 153
        let day = dayOfYear - (153 * mp + 2) / 5 + 1
        let month = mp < 10 ? mp + 3 : mp - 9
        return (yearOfEra + era * 400 + (month <= 2 ? 1 : 0), month, day)
    }

    /// `YYYY-MM-DD`.
    static func text(_ number: Int) -> String {
        let (year, month, day) = parts(number)
        return String(format: "%04d-%02d-%02d", year, month, day)
    }

    static func daysIn(year: Int, month: Int) -> Int {
        switch month {
        case 2: (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 ? 29 : 28
        case 4, 6, 9, 11: 30
        default: 31
        }
    }

    /// 0 for Monday … 6 for Sunday: the Russian week starts on Monday. 1970-01-01 was a Thursday.
    static func weekday(_ number: Int) -> Int {
        ((number + 3) % 7 + 7) % 7
    }

    /// Today in Tashkent: the server's calendar (раздел 5), so a trip does not move the month.
    static func today(at moment: Date) -> Int {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = MonthRange.serverZone
        let parts = calendar.dateComponents([.year, .month, .day], from: moment)
        return from(year: parts.year ?? 1970, month: parts.month ?? 1, day: parts.day ?? 1)
    }

    /// The day as a moment for a chart: noon UTC is the same calendar day in every zone from −11 to +11 hours, so the
    /// chart's `.day` and `.month` units put it on its own day wherever the phone is.
    static func chartDate(_ number: Int) -> Date {
        Date(timeIntervalSince1970: TimeInterval(number) * 86_400 + 43_200)
    }
}
