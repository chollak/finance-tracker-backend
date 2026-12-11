import Foundation
import Testing
@testable import Kapelka

/// The money formulas of the phone by the shared examples of `tests/fixtures/sync/money-cases.json` (#482,
/// `ios-offline-sync.md`, раздел 5): the same file Jest checks the server's functions by (`tests/syncMoneyCases.test.ts`).
/// A new case goes into the file, not into one of the sets.
@Suite("Остатки, итог и месяц — по общим примерам с сервером")
struct MoneyCasesTests {
    @Test("доллары в сумы — как convertUsdToUzsMinor", arguments: try MoneyCasesFile.load().conversions)
    func conversion(_ conversion: MoneyCasesFile.Conversion) {
        #expect(MoneyBook.uzsMinor(usdMinor: conversion.usdMinor, rateMinor: conversion.rateMinor) == conversion.uzsMinor)
    }

    @Test("остатки, итог и итоги месяца", arguments: try MoneyCasesFile.load().cases)
    func moneyCase(_ money: MoneyCasesFile.Case) throws {
        let book = MoneyBook(
            accounts: money.accounts.map(\.copy),
            records: money.transactions.map(\.copy),
            moves: money.moves.map(\.copy),
            usdRateMinor: money.usdRate?.rateMinor
        )

        let summary = book.balances()
        #expect(Dictionary(uniqueKeysWithValues: summary.accounts.map { ($0.id, $0.balanceMinor) }) == money.expected.balances)
        #expect(summary.totalMinor == money.expected.totalMinor)
        #expect(summary.missingRate == money.expected.missingRate)

        let month = try #require(MonthRange(containing: money.today))
        let totals = book.month(month)
        let expected = money.expected.month
        #expect(month.from == expected.from)
        #expect(month.to == expected.to)
        #expect(totals.incomeMinor == expected.incomeMinor)
        #expect(totals.expenseMinor == expected.expenseMinor)
        #expect(totals.needsReviewCount == expected.needsReviewCount)
    }

    @Test("возврат за обед (#934): уменьшает траты месяца, не доход; регулярные и итоги его не видят")
    func refundTakesOffSpending() throws {
        var refund = CopyFixtures.record("back", seq: 2, amountMinor: 8_000_000, type: .income, date: "2026-12-03")
        refund.semanticType = "reimbursement"
        let book = MoneyBook(
            accounts: [CopyFixtures.account(seq: 1)],
            records: [CopyFixtures.record("lunch", seq: 1, amountMinor: 20_000_000, date: "2026-12-02"), refund],
            moves: [], usdRateMinor: nil
        )
        let totals = book.month(try #require(MonthRange(containing: "2026-12-10")))
        #expect(totals.expenseMinor == 12_000_000)
        #expect(totals.incomeMinor == 0)
        #expect(MoneyBook.countsAs(refund) == nil)
        #expect(MoneyBook.countsAs(refund, refunds: true) == .expense)
        #expect(MoneyBook.countedMinor(of: refund, usdRateMinor: nil) == -8_000_000)
    }

    @Test("в файле есть все случаи договора: день открытия, «55$» на сумовом, удалённые, проверка, до FT-100")
    func fileIsTheShared() throws {
        let file = try MoneyCasesFile.load()
        #expect(file.cases.count >= 3)
        #expect(file.conversions.count >= 5)
    }

    @Test("месяц на экране — по Ташкенту, не по поясу телефона")
    func monthInTashkent() throws {
        // 1 января 00:30 в Ташкенте — ещё 31 декабря по UTC и в Европе
        let moment = try #require(ISO8601DateFormatter().date(from: "2026-12-31T19:30:00Z"))
        #expect(MonthRange.current(at: moment) == MonthRange(containing: "2027-01-15"))
        #expect(MonthRange(containing: "2028-02-10")?.to == "2028-02-29")
    }
}

/// `tests/fixtures/sync/money-cases.json`, read from this checkout.
struct MoneyCasesFile: Decodable {
    struct Conversion: Decodable, Sendable, CustomTestStringConvertible {
        let usdMinor: Int
        let rateMinor: Int
        let uzsMinor: Int
        var testDescription: String { "\(usdMinor) центов по \(rateMinor) → \(uzsMinor)" }
    }

    struct Account: Decodable, Sendable {
        let id: String
        let name: String
        let kind: String
        let currency: String
        let openingBalanceMinor: Int
        let openingDate: String
        let openingAt: String?
        let isHidden: Bool

        var copy: CopyAccount {
            CopyAccount(
                id: id, name: name, kind: kind, currency: currency, openingBalanceMinor: openingBalanceMinor,
                openingDate: openingDate, openingAt: openingAt, isHidden: isHidden, sortOrder: 0, seq: 1
            )
        }
    }

    struct Transaction: Decodable, Sendable {
        let id: String
        let accountId: String
        let type: Record.Kind
        let semanticType: String
        let amountMinor: Int
        let currency: String
        let date: String
        let createdAt: String
        let needsReview: Bool
        let isArchived: Bool
        let deletedAt: String?

        var copy: CopyRecord {
            CopyRecord(
                id: id, amountMinor: amountMinor, type: type, semanticType: semanticType, needsReview: needsReview,
                description: "", date: date, merchant: nil, categoryId: "category", accountId: accountId,
                currency: currency, source: nil, clientId: nil, isArchived: isArchived, createdAt: createdAt,
                updatedAt: createdAt, deletedAt: deletedAt, seq: 1
            )
        }
    }

    struct Move: Decodable, Sendable {
        let id: String
        let kind: String
        let fromAccountId: String?
        let toAccountId: String
        let fromAmountMinor: Int?
        let toAmountMinor: Int
        let date: String
        let createdAt: String
        let deletedAt: String?

        var copy: CopyMove {
            CopyMove(
                id: id, kind: kind, fromAccountId: fromAccountId, toAccountId: toAccountId,
                fromAmountMinor: fromAmountMinor, toAmountMinor: toAmountMinor, dealRateMinor: nil, cbuRateMinor: nil,
                date: date, note: nil, createdAt: createdAt, deletedAt: deletedAt, seq: 1
            )
        }
    }

    struct Expected: Decodable, Sendable {
        struct Month: Decodable, Sendable {
            let from: String
            let to: String
            let incomeMinor: Int
            let expenseMinor: Int
            let needsReviewCount: Int
        }

        let balances: [String: Int]
        let totalMinor: Int
        let missingRate: Bool
        let month: Month
    }

    struct Rate: Decodable, Sendable {
        let rateMinor: Int
    }

    struct Case: Decodable, Sendable, CustomTestStringConvertible {
        let name: String
        let today: String
        let usdRate: Rate?
        let accounts: [Account]
        let transactions: [Transaction]
        let moves: [Move]
        let expected: Expected
        var testDescription: String { name }
    }

    let conversions: [Conversion]
    let cases: [Case]

    /// The repository's root, from this file's place in `ios/KapelkaTests/`.
    static let repository = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

    static func load() throws -> MoneyCasesFile {
        let url = repository.appending(path: "tests/fixtures/sync/money-cases.json")
        return try JSONDecoder().decode(MoneyCasesFile.self, from: Data(contentsOf: url))
    }
}
