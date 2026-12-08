import Foundation
import UserNotifications

/// «Скоро» on Home (roadmap №2, 2026-12): the regular payments (#719) expected in the next days, and a reminder the day
/// before each. Nothing is asked of the user: the payments are those «Регулярные платежи» finds in the copy.
struct RegularSoon: Equatable, Sendable, Identifiable {
    let id: String
    let name: String
    /// «Сегодня», «Завтра», «Через 3 дня».
    let when: String
    /// «≈ 120 000 сум»: the usual amount, with its unit.
    let amount: String
    let letter: String
    let color: String

    /// Days ahead Home looks.
    static let days = 7

    /// The payments expected from today to `days` ahead, the nearest first.
    static func make(_ payments: [RegularPayment], today: String) -> [RegularSoon] {
        guard let todayNumber = DayNumber.of(today) else { return [] }
        return payments.compactMap { payment in
            guard let next = DayNumber.of(payment.nextDay) else { return nil }
            let ahead = next - todayNumber
            guard ahead >= 0, ahead <= days else { return nil }
            return RegularSoon(
                id: payment.id, name: payment.name, when: when(ahead),
                amount: "≈" + MoneyText.nonBreakingSpace + MoneyText.format(minor: payment.amountMinor, currency: payment.currency),
                letter: String(payment.name.prefix(1)).uppercased(), color: payment.color
            )
        }
    }

    /// «Сегодня», «Завтра», «Через 2 дня», «Через 5 дней».
    static func when(_ ahead: Int) -> String {
        switch ahead {
        case 0: return "Сегодня"
        case 1: return "Завтра"
        default:
            let tens = ahead % 100
            let ones = ahead % 10
            let word = (11...14).contains(tens) ? "дней" : ones == 1 ? "день" : (2...4).contains(ones) ? "дня" : "дней"
            return "Через \(ahead) \(word)"
        }
    }
}

/// A reminder the day before a regular payment, at 10:00 in Tashkent.
struct RegularReminder: Equatable, Sendable {
    static let prefix = "regular-"
    static let hour = 10

    let id: String
    let body: String
    /// The day of the reminder, `YYYY-MM-DD`, Tashkent's.
    let day: String
    var title = "Регулярный платёж"
    /// The hour of the reminder, Tashkent's.
    var atHour = RegularReminder.hour
    /// Where a tap opens; `nil` — the app as it was.
    var opens: AppPlace?

    /// «Сверка по выписке» once a week (#897): on Sunday at 20:00 — a transfer in the bank's app or a card paid in
    /// plastic passes the Wallet automation by, the statement finds it. A review done in the last 6 days moves it to
    /// the Sunday after.
    static let statementHour = 20

    static func statement(lastReview: Date?, now: Date) -> RegularReminder? {
        let calendar = HomeSummary.tashkent
        let afterReview = lastReview.flatMap { calendar.date(byAdding: .day, value: 6, to: $0) }
        let earliest = max(now, afterReview ?? now)
        guard let moment = calendar.nextDate(
            after: earliest,
            matching: DateComponents(hour: statementHour, minute: 0, weekday: 1),
            matchingPolicy: .nextTime
        ) else { return nil }
        let day = calendar.dateComponents([.year, .month, .day], from: moment)
        return RegularReminder(
            id: prefix + "statement",
            body: "Скачайте выписку банка и сверьте неделю в Kapelka — найдутся переводы и оплаты картой мимо Apple Pay",
            day: String(format: "%04d-%02d-%02d", day.year ?? 0, day.month ?? 0, day.day ?? 0),
            title: "Сверка по выписке",
            atHour: statementHour,
            opens: .statement
        )
    }

    /// «Итоги месяца» (roadmap №5): on the 1st of the next month at 10:00 — the month just ending, summed up in «Обзор».
    static func recap(now: Date) -> RegularReminder? {
        let calendar = HomeSummary.tashkent
        let parts = calendar.dateComponents([.year, .month], from: now)
        guard let year = parts.year, let month = parts.month else { return nil }
        let next = month == 12 ? (year + 1, 1) : (year, month + 1)
        return RegularReminder(
            id: prefix + "recap",
            body: "\(HomeWords.monthNominative[month - 1].capitalized) закончился — итоги месяца в «Обзоре» Kapelka",
            day: String(format: "%04d-%02d-01", next.0, next.1),
            title: "Итоги месяца"
        )
    }

    /// One for each payment whose reminder is still ahead of `now`.
    static func plan(_ payments: [RegularPayment], now: Date) -> [RegularReminder] {
        let calendar = HomeSummary.tashkent
        return payments.compactMap { payment in
            let parts = payment.nextDay.split(separator: "-").compactMap { Int($0) }
            guard parts.count == 3,
                  let next = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: hour)),
                  let moment = calendar.date(byAdding: .day, value: -1, to: next), moment > now
            else { return nil }
            let day = calendar.dateComponents([.year, .month, .day], from: moment)
            return RegularReminder(
                id: prefix + payment.id,
                body: "Завтра — \(payment.name), обычно \(MoneyText.format(minor: payment.amountMinor, currency: payment.currency))",
                day: String(format: "%04d-%02d-%02d", day.year ?? 0, day.month ?? 0, day.day ?? 0)
            )
        }
    }
}

/// Puts the reminders in iOS: the ones of before go, the plan takes their place. Without permission iOS drops them.
protocol RegularReminderCenter: Sendable {
    func replace(with reminders: [RegularReminder]) async
}

struct SystemRegularReminders: RegularReminderCenter {
    func replace(with reminders: [RegularReminder]) async {
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests()
        let old = pending.map(\.identifier).filter { $0.hasPrefix(RegularReminder.prefix) }
        center.removePendingNotificationRequests(withIdentifiers: old)
        for reminder in reminders {
            let parts = reminder.day.split(separator: "-").compactMap { Int($0) }
            guard parts.count == 3 else { continue }
            var when = DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: reminder.atHour)
            when.timeZone = MonthRange.serverZone
            let content = UNMutableNotificationContent()
            content.title = reminder.title
            content.body = reminder.body
            content.threadIdentifier = SystemNoticeCenter.thread
            if let place = reminder.opens {
                content.userInfo = place.userInfo
            }
            let trigger = UNCalendarNotificationTrigger(dateMatching: when, repeats: false)
            try? await center.add(UNNotificationRequest(identifier: reminder.id, content: content, trigger: trigger))
        }
    }
}
