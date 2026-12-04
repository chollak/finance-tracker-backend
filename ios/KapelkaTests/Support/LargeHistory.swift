import Foundation
@testable import Kapelka

/// A generated history of many years (#658): 30 000 records over ~4 years, a few a day, mixed notes, merchants,
/// categories, accounts, income and dollars — what the copy on the phone holds after years of use.
enum LargeHistory {
    static let count = 30_000

    static let accounts = [
        CopyFixtures.account("acc-card", seq: 1, name: "Карта", sortOrder: 0),
        CopyFixtures.account("acc-cash", seq: 2, name: "Наличные", sortOrder: 1),
        CopyFixtures.account("acc-usd", seq: 3, name: "Доллары", sortOrder: 2, currency: "USD"),
    ]

    static let categories = [
        CopyFixtures.category("cat-food", seq: 4, name: "Продукты", color: "mint"),
        CopyFixtures.category("cat-cafe", seq: 5, name: "Кафе", color: "peach"),
        CopyFixtures.category("cat-transport", seq: 6, name: "Транспорт", color: "sky"),
        CopyFixtures.category("cat-home", seq: 7, name: "Дом", color: "lilac"),
        CopyFixtures.category("cat-salary", seq: 8, name: "Зарплата", type: .income, color: "mint"),
    ]

    private static let notes = ["Такси домой", "кофе", "Обед с командой", "Рынок", "бензин", "", "Ёлки", "аптека",
                                "продукты на неделю", "Коммуналка"]
    private static let merchants: [String?] = [nil, "Korzinka", nil, "Makro", nil, "Yandex Go", nil, nil]

    /// Newest first, as the copy orders them; seven or eight a day back from 2026-12-04.
    static func records(_ count: Int = count) -> [CopyRecord] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let start = calendar.date(from: DateComponents(year: 2026, month: 12, day: 4, hour: 12))!
        return (0..<count).map { index in
            let day = calendar.date(byAdding: .day, value: -(index / 8), to: start)!
            let parts = calendar.dateComponents([.year, .month, .day], from: day)
            let date = String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
            let income = index % 40 == 0
            let dollars = index % 97 == 0
            let category = income ? "cat-salary" : categories[index % 4].id
            let time = String(format: "%02d:%02d:00", 22 - index % 8, index % 60)
            return CopyRecord(
                id: "rec-\(index)", amountMinor: (index % 50 + 1) * 1_000_00 + index % 7 * 500_00,
                type: income ? .income : .expense, semanticType: income ? "income" : "expense",
                needsReview: index % 33 == 0, description: notes[index % notes.count], date: date,
                merchant: merchants[index % merchants.count], categoryId: category,
                accountId: dollars ? "acc-usd" : accounts[index % 2].id, currency: dollars ? "USD" : "UZS",
                source: "telegram", clientId: nil, isArchived: false, createdAt: "\(date)T\(time).000Z",
                updatedAt: nil, deletedAt: index % 500 == 0 ? "\(date)T23:00:00.000Z" : nil, seq: count - index
            )
        }
    }

    /// The same as one first synchronisation of a copy.
    static func page(_ records: [CopyRecord]) -> SyncPage {
        SyncPage(
            epoch: "epoch-1",
            cursor: records.count + 10,
            transactions: records,
            accounts: accounts,
            categories: categories,
            settings: CopyFixtures.settings,
            usdRate: CopyFixtures.usdRate
        )
    }
}

/// Wall time of a piece of work, in milliseconds.
enum Stopwatch {
    static func ms(_ work: () throws -> Void) rethrows -> Double {
        let start = ContinuousClock.now
        try work()
        return milliseconds(ContinuousClock.now - start)
    }

    @MainActor
    static func ms(_ work: @MainActor () async throws -> Void) async rethrows -> Double {
        let start = ContinuousClock.now
        try await work()
        return milliseconds(ContinuousClock.now - start)
    }

    static func milliseconds(_ duration: Duration) -> Double {
        Double(duration.components.seconds) * 1000 + Double(duration.components.attoseconds) / 1e15
    }
}
