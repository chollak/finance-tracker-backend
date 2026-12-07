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
