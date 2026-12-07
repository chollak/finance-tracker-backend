import Foundation
import Testing
@testable import Kapelka

/// «Скоро» on Home and the reminders the day before (roadmap №2).
@Suite("Скоро: регулярные платежи на главной и напоминания")
struct RegularSoonTests {
    private func payment(_ id: String, next: String, currency: String = "UZS", amount: Int = 12_000_000) -> RegularPayment {
        RegularPayment(
            id: id, name: id, categoryName: nil, color: "mint", currency: currency, amountMinor: amount,
            lastMinor: amount, months: 3, lastDay: "2026-11-15", nextDay: next, lastRecordId: id
        )
    }

    @Test("на неделю вперёд, сегодня и завтра словами; прошедшие и дальние — нет")
    func soon() {
        let payments = [
            payment("Netflix", next: "2026-12-07", currency: "USD", amount: 1099),
            payment("Аренда", next: "2026-12-08"),
            payment("Интернет", next: "2026-12-11"),
            payment("Спортзал", next: "2026-12-14"),
            payment("Прошлый", next: "2026-12-06"),
            payment("Дальний", next: "2026-12-15"),
        ]
        let soon = RegularSoon.make(payments, today: "2026-12-07")
        #expect(soon.map(\.name) == ["Netflix", "Аренда", "Интернет", "Спортзал"])
        #expect(soon.map(\.when) == ["Сегодня", "Завтра", "Через 4 дня", "Через 7 дней"])
        #expect(soon[0].amount == "≈\u{00A0}10,99\u{00A0}USD")
        #expect(soon[1].amount == "≈\u{00A0}120\u{00A0}000\u{00A0}сум")
        #expect(soon[1].letter == "А")
    }

    @Test("склонение «день»")
    func days() {
        #expect(RegularSoon.when(2) == "Через 2 дня")
        #expect(RegularSoon.when(5) == "Через 5 дней")
        #expect(RegularSoon.when(21) == "Через 21 день")
        #expect(RegularSoon.when(11) == "Через 11 дней")
    }

    @Test("напоминание — накануне в 10:00 по Ташкенту, только ещё не прошедшее")
    func reminders() {
        // 2026-12-07 12:00 in Tashkent
        let now = Date(timeIntervalSince1970: 1_796_626_800)
        let plan = RegularReminder.plan([
            payment("Аренда", next: "2026-12-10"),
            payment("Сегодня", next: "2026-12-08"),
        ], now: now)
        #expect(plan == [RegularReminder(
            id: "regular-Аренда", body: "Завтра — Аренда, обычно 120\u{00A0}000\u{00A0}сум", day: "2026-12-09"
        )])
    }
}
