import Foundation
@testable import Kapelka

/// Answers of `/api/statements/*` as the server writes them (`statement-import.md`); the values are made up.
enum StatementBodies {
    static func operation(
        _ externalId: String, card: String? = "4821", source: String = "tbc", amount: Int = 1_864_000,
        direction: String = "debit", kind: String = "purchase", merchant: String = "DEMO MARKET",
        at occurredAt: String = "2026-11-21T08:02:00+05:00", status: String = "completed", extra: String = ""
    ) -> String {
        let card = card.map { "\"\($0)\"" } ?? "null"
        return """
            {"source":"\(source)","externalId":"\(externalId)","cardLast4":\(card),"occurredAt":"\(occurredAt)",\
            "amountMinor":\(amount),"currency":"UZS","direction":"\(direction)","kind":"\(kind)",\
            "merchant":"\(merchant)","pending":\(status == "pending"),"status":"\(status)","statusLabel":""\(extra)}
            """
    }

    static func parsed(source: String = "tbc", _ operations: [String], warnings: String = "[]") -> String {
        """
        {"success":true,"data":{"source":"\(source)","operations":[\(operations.joined(separator: ","))],\
        "warnings":\(warnings)},"timestamp":"2026-12-04T10:00:00.000Z"}
        """
    }

    static func category(_ id: String, _ name: String, color: String = "peach", sure: Bool = true) -> String {
        """
        {"id":"\(id)","name":"\(name)","color":"\(color)","by":"history","sure":\(sure)}
        """
    }

    static func review(
        already: [String] = [], new: [String] = [], transfer: [String] = [], ask: [String] = [], skip: [String] = [],
        summary: String = #"{"operations":0,"from":null,"to":null}"#
    ) -> String {
        """
        {"success":true,"data":{"already":[\(already.joined(separator: ","))],"new":[\(new.joined(separator: ","))],\
        "transfer":[\(transfer.joined(separator: ","))],"ask":[\(ask.joined(separator: ","))],\
        "skip":[\(skip.joined(separator: ","))],"summary":\(summary)}}
        """
    }

    static func newItem(_ operation: String, account: String = "card", type: String = "expense", category: String) -> String {
        #"{"operation":\#(operation),"accountId":"\#(account)","type":"\#(type)","category":\#(category)}"#
    }

    static func askItem(_ operation: String, account: String? = "card", reason: String, category: String = "null") -> String {
        let account = account.map { "\"\($0)\"" } ?? "null"
        return #"{"operation":\#(operation),"accountId":\#(account),"reason":"\#(reason)","category":\#(category)}"#
    }

    static func transferItem(_ operations: [String], from: String, to: String, amount: Int, reason: String = "pair",
                             at occurredAt: String = "2026-11-26T10:02:00+05:00") -> String {
        """
        {"operations":[\(operations.joined(separator: ","))],"fromAccountId":"\(from)","toAccountId":"\(to)",\
        "amountMinor":\(amount),"currency":"UZS","occurredAt":"\(occurredAt)","reason":"\(reason)"}
        """
    }

    static func committed(expense: Int = 1, amount: Int = 1_864_000, moves: Int = 0, balance: Int = 241_800_000) -> String {
        """
        {"success":true,"data":{"records":[],"moves":[],"written":{"records":\(expense),"moves":\(moves)},\
        "summary":{"expense":{"count":\(expense),"amountMinor":\(amount)},"income":{"count":0,"amountMinor":0},\
        "moves":{"count":\(moves),"amountMinor":0}},\
        "accounts":[{"id":"card","name":"Карта TBC","currency":"UZS","balanceMinor":\(balance)}]}}
        """
    }

    static func conflict(_ externalId: String, reason: String = "taken_as_move") -> String {
        """
        {"success":false,"error":{"code":"CONFLICT","message":"Taken otherwise","context":{"reason":"\(reason)",\
        "externalId":"\(externalId)"},"timestamp":"2026-12-04T10:00:00.000Z"}}
        """
    }

    static func decode<Value: Decodable>(_ type: Value.Type, data json: String) throws -> Value {
        try JSONDecoder().decode(StatementEnvelope<Value>.self, from: Data(json.utf8)).data
    }
}

struct StatementEnvelope<Value: Decodable>: Decodable {
    let data: Value
}
