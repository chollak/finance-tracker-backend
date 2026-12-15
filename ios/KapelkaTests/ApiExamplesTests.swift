import Foundation
import Testing
@testable import Kapelka

/// The app's Codable against the server's schema (#785): `tests/fixtures/api/examples.json` holds answers Jest checks
/// against `docs/api/openapi.yaml` (`tests/apiExamples.test.ts`), and the app must read every one of them whole. Its
/// lists are lenient — a row it cannot read is dropped silently — so each test compares the counts: a field the server
/// sends otherwise than the app expects shows here as a lost row, not in a user's empty screen.
@Suite("Ответы сервера по общей схеме API читаются целиком")
struct ApiExamplesTests {
    @Test("быстрая запись: записи, без суммы, не записано — ничего не теряется", arguments: try ApiExamples.load("QuickCaptureResult"))
    func quickCapture(_ example: ApiExamples.Example) throws {
        let answer = try JSONDecoder().decode(CaptureAnswer.self, from: example.data)
        let json = example.object

        #expect(answer.status.rawValue == json["status"] as? String)
        #expect(answer.ack.title == (json["ack"] as? [String: Any])?["title"] as? String)
        #expect(answer.repeated == (json["repeated"] as? Bool ?? false))

        let transactions = json["transactions"] as? [[String: Any]] ?? []
        try #require(answer.transactions.count == transactions.count)
        for (record, sent) in zip(answer.transactions, transactions) {
            #expect(record.id == sent["id"] as? String)
            #expect(record.amountMinor == sent["amountMinor"] as? Int)
            #expect(record.assumptions.count == (sent["assumptions"] as? [Any])?.count ?? 0)
            #expect(record.deletedAt == sent["deletedAt"] as? String)
        }
        #expect(answer.withoutAmount.count == (json["withoutAmount"] as? [Any])?.count ?? 0)
        #expect(answer.notWritten.count == (json["notWritten"] as? [Any])?.count ?? 0)
    }

    @Test("синхронизация: строки копии, удалённые и проверки — ничего не теряется", arguments: try ApiExamples.load("SyncAnswer"))
    func sync(_ example: ApiExamples.Example) throws {
        let page = try JSONDecoder().decode(SyncPage.self, from: example.data)
        let json = example.object
        func count(_ key: String) -> Int { (json[key] as? [Any])?.count ?? -1 }

        #expect(page.epoch == json["epoch"] as? String)
        #expect(page.cursor == json["cursor"] as? Int)
        #expect(page.hasMore == json["hasMore"] as? Bool)
        #expect(page.reset == json["reset"] as? Bool)
        #expect(page.transactions.count == count("transactions"))
        #expect(page.accounts.count == count("accounts"))
        #expect(page.moves.count == count("moves"))
        #expect(page.categories.count == count("categories"))
        #expect(page.deleted.count == count("deleted"))

        if let checks = json["checks"] as? [String: Any] {
            let data = try JSONSerialization.data(withJSONObject: checks)
            let decoded = try JSONDecoder().decode(SyncChecks.self, from: data)
            #expect(decoded.accounts.count == (checks["accounts"] as? [Any])?.count)
        } else {
            #expect(page.checks == nil)
        }
    }

    @Test("перемещение: id для «Вернуть» и записанная разница", arguments: try ApiExamples.load("AccountMove"))
    func move(_ example: ApiExamples.Example) throws {
        let move = try JSONDecoder().decode(SavedMove.self, from: example.data)
        #expect(move.id == example.object["id"] as? String)
        #expect(move.toAmountMinor == example.object["toAmountMinor"] as? Int)
    }

    @Test("выписка: все операции файла читаются", arguments: try ApiExamples.load("ParsedStatement"))
    func parsedStatement(_ example: ApiExamples.Example) throws {
        let statement = try JSONDecoder().decode(ParsedStatement.self, from: example.data)
        let json = example.object
        let operations = json["operations"] as? [[String: Any]] ?? []
        #expect(statement.source == json["source"] as? String)
        try #require(statement.operations.count == operations.count)
        for (operation, sent) in zip(statement.operations, operations) {
            #expect(operation.externalId == sent["externalId"] as? String)
            #expect(operation.amountMinor == sent["amountMinor"] as? Int)
            #expect(operation.isCredit == (sent["direction"] as? String == "credit"))
            #expect(operation.cardLast4 == sent["cardLast4"] as? String)
        }
        #expect(statement.warnings.count == (json["warnings"] as? [Any])?.count)
    }

    @Test("сверка выписки: каждая группа и итоги целиком", arguments: try ApiExamples.load("StatementReview"))
    func statementReview(_ example: ApiExamples.Example) throws {
        let review = try JSONDecoder().decode(StatementReview.self, from: example.data)
        let json = example.object
        func count(_ key: String) -> Int { (json[key] as? [Any])?.count ?? -1 }

        #expect(review.already.count == count("already"))
        #expect(review.new.count == count("new"))
        #expect(review.transfer.count == count("transfer"))
        #expect(review.ask.count == count("ask"))
        #expect(review.skip.count == count("skip"))

        let summary = json["summary"] as? [String: Any] ?? [:]
        func group(_ key: String) -> [String: Any] { summary[key] as? [String: Any] ?? [:] }
        #expect(review.summary.operations == summary["operations"] as? Int)
        #expect(review.summary.from == summary["from"] as? String)
        #expect(review.summary.already.count == group("already")["count"] as? Int)
        #expect(review.summary.already.sources.count == (group("already")["sources"] as? [Any])?.count)
        #expect(review.summary.new.debitMinor == group("new")["debitMinor"] as? Int)
        #expect(review.summary.ask.count == group("ask")["count"] as? Int)

        let asks = json["ask"] as? [[String: Any]] ?? []
        for (ask, sent) in zip(review.ask, asks) {
            #expect(ask.reason == sent["reason"] as? String)
            #expect((ask.category == nil) == (sent["category"] is NSNull))
        }
        let already = json["already"] as? [[String: Any]] ?? []
        for (row, sent) in zip(review.already, already) {
            let match = sent["match"] as? [String: Any] ?? [:]
            #expect(row.matchKind == match["kind"] as? String)
            #expect(row.matchedBy == match["by"] as? String)
            #expect(row.source == match["source"] as? String)
        }
    }

    @Test("запись выписки: что записано, итоги и остатки счетов", arguments: try ApiExamples.load("StatementCommit"))
    func statementCommit(_ example: ApiExamples.Example) throws {
        let committed = try JSONDecoder().decode(StatementCommitted.self, from: example.data)
        let json = example.object
        let written = json["written"] as? [String: Any] ?? [:]
        let summary = json["summary"] as? [String: Any] ?? [:]
        func total(_ key: String) -> [String: Any] { summary[key] as? [String: Any] ?? [:] }

        #expect(committed.writtenRecords == written["records"] as? Int)
        #expect(committed.writtenMoves == written["moves"] as? Int)
        #expect(committed.expense.count == total("expense")["count"] as? Int)
        #expect(committed.expense.amountMinor == total("expense")["amountMinor"] as? Int)
        #expect(committed.moves.amountMinor == total("moves")["amountMinor"] as? Int)
        #expect(committed.accounts.count == (json["accounts"] as? [Any])?.count)
        // #976: the adjustments that may count an operation twice, each read
        let adjustments = (json["accounts"] as? [[String: Any]] ?? []).map { ($0["earlierAdjustments"] as? [Any])?.count ?? 0 }
        #expect(committed.accounts.map(\.earlierAdjustments.count) == adjustments)
    }

    @Test("«Спросить Kapelka»: ответ и день фактов", arguments: try ApiExamples.load("AskAnswer"))
    func ask(_ example: ApiExamples.Example) throws {
        let answer = try JSONDecoder().decode(AskAnswer.self, from: example.data)
        #expect(answer.answer == example.object["answer"] as? String)
        #expect(answer.asOf == example.object["asOf"] as? String)
    }

    @Test("копилка: с счётом и без, со сроком и без", arguments: try ApiExamples.load("SavingsGoal"))
    func savingsGoal(_ example: ApiExamples.Example) throws {
        let goal = try JSONDecoder().decode(SavingsGoal.self, from: example.data)
        let json = example.object
        #expect(goal.id == json["id"] as? String)
        #expect(goal.targetMinor == json["targetMinor"] as? Int)
        #expect(goal.accountId == json["accountId"] as? String)
        #expect(goal.dueOn == json["dueOn"] as? String)
    }

    @Test("правило магазина: магазин, ключ и категория", arguments: try ApiExamples.load("MerchantRule"))
    func merchantRule(_ example: ApiExamples.Example) throws {
        let rule = try JSONDecoder().decode(MerchantRule.self, from: example.data)
        #expect(rule.merchant == example.object["merchant"] as? String)
        #expect(rule.merchantKey == example.object["merchantKey"] as? String)
        #expect(rule.categoryId == example.object["categoryId"] as? String)
    }
}

/// `tests/fixtures/api/examples.json`, read from this checkout.
enum ApiExamples {
    struct Example: CustomTestStringConvertible, @unchecked Sendable {
        let name: String
        let index: Int
        let data: Data
        let object: [String: Any]
        var testDescription: String { "\(name) №\(index + 1)" }
    }

    /// The repository's root, from this file's place in `ios/KapelkaTests/`.
    static let repository = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

    static func load(_ name: String) throws -> [Example] {
        let url = repository.appending(path: "tests/fixtures/api/examples.json")
        let root = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]
        let list = root?[name] as? [[String: Any]] ?? []
        return try list.enumerated().map { index, object in
            Example(name: name, index: index, data: try JSONSerialization.data(withJSONObject: object), object: object)
        }
    }
}
