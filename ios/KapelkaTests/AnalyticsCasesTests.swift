import Foundation
import Testing
@testable import Kapelka

/// Analytics of the phone by the shared examples of `tests/fixtures/sync/analytics-cases.json` (#656): the same file
/// Jest checks `GET /api/analytics` and `/api/analytics/categories/:id` by (`tests/syncAnalyticsCases.test.ts`). The
/// month counted from the copy says what the Mini App says. A new case goes into the file, not into one of the sets.
@Suite("Аналитика месяца — по общим примерам с сервером")
struct AnalyticsCasesTests {
    @Test("итог, сравнение, категории, вывод и доллары — как /api/analytics", arguments: try AnalyticsCasesFile.load().queries)
    func query(_ query: AnalyticsCasesFile.Query) throws {
        let analytics = query.analytics
        let book = AnalyticsBook.make(
            records: analytics.transactions.map(\.copy),
            categories: analytics.categories.map(\.copy),
            accounts: [],
            usdRate: analytics.usdRate.map {
                .object(["effective": .object(["rateMinor": .number(Double($0.rateMinor)), "source": .string($0.source)])])
            }
        )
        let today = try #require(DayNumber.of(analytics.today))
        let month = try #require(DayNumber.of("\(query.month)-01"))
        let report = AnalyticsReport.make(
            book, kind: query.type, period: .containing(month, span: .month), today: today
        )
        let expected = query.expected

        #expect(DayNumber.text(report.frame.period.from) == expected.period.from)
        #expect(DayNumber.text(report.frame.period.to) == expected.period.to)
        #expect(!report.frame.isCurrent == expected.period.wholeMonth)
        #expect(report.frame.compared.map { DayNumber.text($0.from) } == expected.previous?.from)
        #expect(report.frame.compared.map { DayNumber.text($0.to) } == expected.previous?.to)
        #expect(report.frame.compared?.isWhole == expected.previous?.wholeMonth)
        #expect(String(DayNumber.text(report.frame.first.from).prefix(7)) == expected.firstMonth)
        #expect(report.frame.firstDays?.days == expected.firstDays?.days)
        #expect(report.frame.firstDays?.daysLeft == expected.firstDays?.daysLeft)
        #expect(report.comparable == expected.comparable)
        #expect(report.totalMinor == expected.totalMinor)
        #expect(report.hasUsd == expected.hasUsd)
        #expect(report.previousTotalMinor == expected.previousTotalMinor)
        #expect(report.change.map(AnalyticsCasesFile.Change.init) == expected.change)
        #expect(report.rows.map(AnalyticsCasesFile.Row.init) == expected.categories)
        #expect(report.insight.map(AnalyticsCasesFile.Insight.init) == expected.insight.map(AnalyticsCasesFile.Insight.init))
        #expect(report.usd.present == expected.usd.present)
        #expect(report.usd.missingRate == expected.usd.missingRate)
        #expect(report.usd.rateMinor == expected.usd.rateMinor)
        #expect(report.usd.source == expected.usd.source)

        for (key, ids) in expected.records {
            let records = AnalyticsCategoryPage.records(book, key: key, kind: query.type, period: report.frame.period)
            #expect(records.map(\.id) == ids, "операции «\(key)»")
        }
    }

    @Test("в файле есть все случаи договора: середина месяца, доходы, прошлый и первый месяц, первые дни")
    func fileIsTheShared() throws {
        #expect(try AnalyticsCasesFile.load().queries.count >= 6)
    }
}

/// `tests/fixtures/sync/analytics-cases.json`, read from this checkout.
struct AnalyticsCasesFile: Decodable {
    struct Category: Decodable, Sendable {
        let id: String
        let name: String
        let type: Record.Kind
        let color: String
        let isHidden: Bool

        var copy: CopyCategory {
            CopyCategory(id: id, type: type, name: name, color: color, isHidden: isHidden, isOther: false, sortOrder: 0,
                         presetKey: nil, seq: 1)
        }
    }

    struct Transaction: Decodable, Sendable {
        let id: String
        let categoryId: String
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
                description: "", date: date, merchant: nil, categoryId: categoryId, accountId: "card",
                currency: currency, source: nil, clientId: nil, isArchived: isArchived, createdAt: createdAt,
                updatedAt: createdAt, deletedAt: deletedAt, seq: 1
            )
        }
    }

    struct Rate: Decodable, Sendable {
        let rateMinor: Int
        let source: String
    }

    struct Period: Decodable, Sendable {
        let from: String
        let to: String
        let wholeMonth: Bool
    }

    struct FirstDays: Decodable, Sendable {
        let days: Int
        let daysLeft: Int
    }

    struct Change: Decodable, Equatable, Sendable {
        let kind: String
        let percent: Int?
        let diffMinor: Int

        init(_ change: AnalyticsReport.Change) {
            kind = switch change.kind {
            case .up: "up"
            case .down: "down"
            case .same: "same"
            case .new: "new"
            case .soFar: "so_far"
            case .notYet: "not_yet"
            }
            percent = change.percent
            diffMinor = change.diffMinor
        }
    }

    struct Row: Decodable, Equatable, Sendable {
        let categoryId: String
        let name: String
        let amountMinor: Int
        let count: Int
        let sharePercent: Int
        let hasUsd: Bool
        let previousMinor: Int?
        let previousCount: Int?
        let change: Change?

        init(_ row: AnalyticsReport.Row) {
            categoryId = row.category.key
            name = row.category.name
            amountMinor = row.amountMinor
            count = row.count
            sharePercent = row.sharePercent
            hasUsd = row.hasUsd
            previousMinor = row.previousMinor
            previousCount = row.previousCount
            change = row.change.map(Change.init)
        }
    }

    /// The insight as the server words it, the parts the phone shows.
    struct ServerInsight: Decodable, Sendable {
        let kind: String
        let name: String?
        let direction: String?
        let diffMinor: Int?
        let amountMinor: Int?
        let sharePercent: Int?
        let days: Int?
        let daysLeft: Int?
    }

    struct Insight: Equatable, Sendable {
        let text: String

        init(_ insight: AnalyticsReport.Insight) {
            text = switch insight {
            case let .change(name, up, diff): "change \(name) \(up ? "up" : "down") \(diff)"
            case let .new(name, amount): "new \(name) \(amount)"
            case let .largest(name, share): "largest \(name) \(share)"
            case let .tooEarly(days, left): "too_early \(days) \(left)"
            }
        }

        init(_ insight: ServerInsight) {
            text = switch insight.kind {
            case "change": "change \(insight.name ?? "") \(insight.direction ?? "") \(insight.diffMinor ?? 0)"
            case "new": "new \(insight.name ?? "") \(insight.amountMinor ?? 0)"
            case "largest": "largest \(insight.name ?? "") \(insight.sharePercent ?? 0)"
            default: "too_early \(insight.days ?? 0) \(insight.daysLeft ?? 0)"
            }
        }
    }

    struct Usd: Decodable, Sendable {
        let present: Bool
        let missingRate: Bool
        let rateMinor: Int?
        let source: String?
    }

    struct Expected: Decodable, Sendable {
        let period: Period
        let previous: Period?
        let firstMonth: String
        let firstDays: FirstDays?
        let comparable: Bool
        let totalMinor: Int
        let hasUsd: Bool
        let previousTotalMinor: Int?
        let change: Change?
        let categories: [Row]
        let insight: ServerInsight?
        let usd: Usd
        let records: [String: [String]]
    }

    struct Case: Decodable, Sendable {
        struct Asked: Decodable, Sendable {
            let month: String
            let type: Record.Kind
            let expected: Expected
        }

        let name: String
        let today: String
        let usdRate: Rate?
        let categories: [Category]
        let transactions: [Transaction]
        let queries: [Asked]
    }

    /// One month and kind of one case.
    struct Query: Sendable, CustomTestStringConvertible {
        let analytics: Case
        let month: String
        let type: Record.Kind
        let expected: Expected
        var testDescription: String { "\(analytics.name.prefix(40)) · \(month) \(type.rawValue)" }
    }

    let cases: [Case]

    var queries: [Query] {
        cases.flatMap { analytics in
            analytics.queries.map { Query(analytics: analytics, month: $0.month, type: $0.type, expected: $0.expected) }
        }
    }

    static func load() throws -> AnalyticsCasesFile {
        let url = MoneyCasesFile.repository.appending(path: "tests/fixtures/sync/analytics-cases.json")
        return try JSONDecoder().decode(AnalyticsCasesFile.self, from: Data(contentsOf: url))
    }
}
