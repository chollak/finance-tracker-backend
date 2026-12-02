import Foundation

/// The settings' line about this build's signature (#450): «Подпись сборки — до 9 декабря, 3 дня». Less than two days
/// left — urgent, with the time: then is the moment to re-sign in Xcode.
struct SignatureLine: Equatable, Sendable {
    let text: String
    let isUrgent: Bool
    /// The signature has ended: the footer says what to do now, not how to be in time (#460).
    let isExpired: Bool

    static let urgentWithin: TimeInterval = 2 * 24 * 60 * 60

    init(text: String, isUrgent: Bool, isExpired: Bool = false) {
        self.text = text
        self.isUrgent = isUrgent
        self.isExpired = isExpired
    }

    /// The text under the line.
    var footer: String {
        isExpired
            ? "Подпись истекла: после закрытия приложение не откроется, а оплаты Apple Pay не запишутся. "
                + "Подключите iPhone к маку и снова нажмите Run в Xcode."
            : "Сборка с бесплатным Apple ID живёт 7 дней. До срока подключите iPhone и снова нажмите Run в Xcode — "
                + "иначе приложение не откроется, а оплаты Apple Pay не запишутся."
    }

    /// Nil when the build has no signature date (the simulator, the App Store).
    static func of(expiresAt: Date?, now: Date, calendar: Calendar) -> SignatureLine? {
        guard let expiresAt else { return nil }
        // A non-breaking space: «9 декабря» never splits across lines (#312)
        let day = RussianDate.formatter("d MMMM", calendar).string(from: expiresAt)
            .replacingOccurrences(of: " ", with: "\u{00A0}")
        let time = RussianDate.formatter("HH:mm", calendar).string(from: expiresAt)
        guard expiresAt > now else {
            return SignatureLine(text: "Подпись сборки истекла \(day) в \(time)", isUrgent: true, isExpired: true)
        }
        let isUrgent = expiresAt.timeIntervalSince(now) < urgentWithin
        let days = calendar.dateComponents(
            [.day],
            from: calendar.startOfDay(for: now),
            to: calendar.startOfDay(for: expiresAt)
        ).day ?? 0
        let left: String
        switch days {
        case ...0: left = "сегодня в \(time)"
        case 1: left = "завтра в \(time)"
        default:
            let count = "\(days) \(RussianPlural.form(days, one: "день", few: "дня", many: "дней"))"
            left = isUrgent ? "\(count), в \(time)" : count
        }
        return SignatureLine(text: "Подпись сборки — до \(day), \(left)", isUrgent: isUrgent)
    }
}
