import Foundation

/// The settings' line about this build's signature (#450): «Подпись сборки — до 9 декабря, 3 дня». Less than two days
/// left — urgent, with the time: then is the moment to re-sign in Xcode.
struct SignatureLine: Equatable, Sendable {
    let text: String
    let isUrgent: Bool

    static let urgentWithin: TimeInterval = 2 * 24 * 60 * 60

    /// Nil when the build has no signature date (the simulator, the App Store).
    static func of(expiresAt: Date?, now: Date, calendar: Calendar) -> SignatureLine? {
        guard let expiresAt else { return nil }
        let day = RussianDate.formatter("d MMMM", calendar).string(from: expiresAt)
        let time = RussianDate.formatter("HH:mm", calendar).string(from: expiresAt)
        guard expiresAt > now else {
            return SignatureLine(text: "Подпись сборки истекла \(day) в \(time)", isUrgent: true)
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
