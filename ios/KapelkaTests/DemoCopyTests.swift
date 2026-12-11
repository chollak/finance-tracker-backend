import Foundation
import Testing
@testable import Kapelka

#if DEBUG && targetEnvironment(simulator)
/// The demo of the UI tests at a real person's scale (#948): the screens are checked on it, so it must stay big.
@Suite("Демо-данные масштаба настоящего пользователя (#948)")
struct DemoCopyTests {
    private static let now = Date(timeIntervalSince1970: 1_796_000_000)

    @Test("четыре месяца, сотни записей, оборот больше 100 млн сум")
    func scale() {
        let page = DemoCopy.page(now: Self.now)
        #expect(page.transactions.count > 400)
        let uzs = page.transactions.filter { $0.currency == "UZS" }
        let income = uzs.filter { $0.type == .income }.reduce(0) { $0 + $1.amountMinor }
        let spent = uzs.filter { $0.type == .expense }.reduce(0) { $0 + $1.amountMinor }
        // The turnover Shukur asked for (#948): over 100 million сум, both ways
        #expect(income + spent > 100_000_000 * 100)
        #expect(income > 50_000_000 * 100)
        #expect(spent > 50_000_000 * 100)
        #expect(Set(page.transactions.map(\.date)).count >= DemoCopy.days - 1)
    }

    @Test("все виды записей и счетов: возврат, долг, вклад, доллары, переводы, обмен, скрытые счета, «Проверить»")
    func kinds() {
        let page = DemoCopy.page(now: Self.now)
        let semantics = Set(page.transactions.map(\.semanticType))
        #expect(semantics.isSuperset(of: ["expense", "income", "reimbursement", "debt", "saving_deposit"]))
        #expect(page.transactions.contains { $0.currency == "USD" })
        #expect(page.transactions.contains(where: \.needsReview))
        #expect(Set(page.moves.map(\.kind)) == ["transfer", "exchange", "adjustment"])
        #expect(page.accounts.filter(\.isHidden).count == 2)
        #expect(page.transactions.contains { ($0.merchant?.count ?? 0) > 60 })
        // The day of #946: millions spent and dollars both ways
        #expect(page.transactions.contains { $0.amountMinor == 1_431_748_100 })
    }

    @Test("одни и те же данные при каждом запуске")
    func sameEveryRun() {
        #expect(DemoCopy.page(now: Self.now) == DemoCopy.page(now: Self.now))
    }
}
#endif
