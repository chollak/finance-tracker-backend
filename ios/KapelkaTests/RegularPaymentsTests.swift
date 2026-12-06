import Foundation
import Testing
@testable import Kapelka

/// «Регулярные платежи» (#719): found in the copy.
@Suite("Регулярные платежи (#719)")
struct RegularPaymentsTests {
    private func pay(_ id: String, _ merchant: String, _ date: String, _ amount: Int = 9_900_000) -> CopyRecord {
        CopyFixtures.record(id, seq: 0, amountMinor: amount, description: "", merchant: merchant, date: date)
    }

    @Test("раз в месяц три месяца на похожую сумму — регулярный; метро каждый день и разовая покупка — нет")
    func finds() {
        var records = [
            pay("n1", "Netflix", "2026-09-15"), pay("n2", "NETFLIX", "2026-10-15"),
            pay("n3", "Netflix", "2026-11-15", 10_900_000),
            pay("once", "Mediapark", "2026-11-02", 500_000_000),
            pay("old1", "Gym", "2026-03-01"), pay("old2", "Gym", "2026-04-01"), pay("old3", "Gym", "2026-05-01"),
            pay("v1", "Vary", "2026-09-01", 100_000), pay("v2", "Vary", "2026-10-01", 900_000),
            pay("v3", "Vary", "2026-11-01", 3_000_000),
        ]
        for month in 9...11 {
            for day in 1...20 {
                records.append(pay("m\(month)-\(day)", "Metro", String(format: "2026-%02d-%02d", month, day), 250_000))
            }
        }
        let found = RegularPayments.find(records, categories: [], today: "2026-12-06")
        #expect(found.map(\.name) == ["Netflix"])
        let netflix = found[0]
        #expect(netflix.amountMinor == 9_900_000)
        #expect(netflix.lastMinor == 10_900_000)
        #expect(netflix.rose)
        #expect(netflix.months == 3)
        #expect(netflix.nextDay == "2026-12-15")
        #expect(netflix.lastRecordId == "n3")
        #expect(RegularPayments.monthlyMinor(found) == 9_900_000)
    }

    @Test("следующий — через месяц; 31-е короткого месяца — последний день")
    func monthLater() {
        #expect(RegularPayments.monthLater("2026-01-31") == "2026-02-28")
        #expect(RegularPayments.monthLater("2028-01-31") == "2028-02-29")
        #expect(RegularPayments.monthLater("2026-12-05") == "2027-01-05")
    }

    @Test("итог в сумах; доллары не пропадают молча — «и ещё 10,99 USD»")
    func otherCurrencies() {
        func payment(_ id: String, _ currency: String, _ amount: Int) -> RegularPayment {
            RegularPayment(
                id: id, name: id, categoryName: nil, color: "mist", currency: currency, amountMinor: amount,
                lastMinor: amount, months: 3, lastDay: "2026-11-15", nextDay: "2026-12-15", lastRecordId: id
            )
        }
        let rent = payment("rent", "UZS", 450_000_000)
        let netflix = payment("netflix", "USD", 1099)
        let spotify = payment("spotify", "USD", 599)
        #expect(RegularPayments.monthlyMinor([rent, netflix, spotify]) == 450_000_000)
        #expect(RegularPayments.otherCurrencies([rent, netflix, spotify]) == "и ещё 16,98\u{00A0}USD")
        #expect(RegularPayments.otherCurrencies([rent]) == nil)
    }

    @Test("слово «платёж» по числу")
    func words() {
        #expect(RegularPaymentsView.payments(1) == "платёж")
        #expect(RegularPaymentsView.payments(3) == "платежа")
        #expect(RegularPaymentsView.payments(11) == "платежей")
        #expect(RegularPaymentsView.payments(25) == "платежей")
    }
}
