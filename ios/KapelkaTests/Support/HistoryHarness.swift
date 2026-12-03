import Foundation
@testable import Kapelka

/// Bodies of the records routes as the server sends them (`docs/pastel/api.md`). A record has the fields of
/// `mapToTransaction` in `SqliteTransactionRepository.ts`: the example in `api.md` shortens them to `"…": "…"`.
enum RecordsReply {
    static func record(
        id: String = "3f1c0d2e-7a4b-4c55-9d8e-2a6f1b3c4d5e",
        date: String = "2026-10-29",
        createdAt: String = "2026-10-29T09:32:05.000Z",
        type: String = "expense",
        amountMinor: Int = 2_500_000,
        currency: String = "UZS",
        categoryId: String = "cat-cafe",
        category: String = "Кафе",
        description: String = "кофе",
        merchant: String? = nil,
        needsReview: Bool = false,
        accountId: String? = "acc-card",
        clientId: String? = nil
    ) -> String {
        let merchantJSON = merchant.map { "\"\($0)\"" } ?? "null"
        let accountJSON = accountId.map { "\"\($0)\"" } ?? "null"
        // Only a record sent with a client id carries the key (FT-106)
        let clientIdJSON = clientId.map { #","clientId":"\#($0)""# } ?? ""
        return """
            {"id":"\(id)","amountMinor":\(amountMinor),"amount":\(Double(amountMinor) / 100),"type":"\(type)",\
            "semanticType":"\(type)","needsReview":\(needsReview),"description":"\(description)","date":"\(date)",\
            "userId":"user-uuid","merchant":\(merchantJSON),"originalText":"\(description)","categoryId":"\(categoryId)",\
            "category":"\(category)","categoryColor":"rose","accountId":\(accountJSON),"currency":"\(currency)",\
            "source":"ios_shortcut","isArchived":false,"createdAt":"\(createdAt)"\(clientIdJSON)}
            """
    }

    /// `GET /api/transactions`: `summary` is `null` without a search or a filter (FT-116).
    static func page(_ items: [String], nextCursor: String? = nil, summary: String = "null") -> String {
        let cursor = nextCursor.map { "\"\($0)\"" } ?? "null"
        return """
            {"success":true,"data":{"items":[\(items.joined(separator: ","))],"nextCursor":\(cursor),\
            "summary":\(summary)},"timestamp":"2026-10-29T10:00:00.000Z"}
            """
    }

    /// The category of `api.md`, «Категории (FT-099)», word for word.
    static func category(
        id: String = "cat-cafe",
        type: String = "expense",
        name: String = "Кафе",
        isHidden: Bool = false
    ) -> String {
        """
        {"id":"\(id)","type":"\(type)","name":"\(name)","color":"rose","isHidden":\(isHidden),\
        "isOther":false,"sortOrder":20,"presetKey":"cafe","userId":"user-uuid"}
        """
    }

    static func categories(_ items: [String]) -> String {
        #"{"success":true,"data":[\#(items.joined(separator: ","))],"timestamp":"2026-10-29T10:00:00.000Z"}"#
    }

    /// An account of `api.md`, «Счета (FT-101)», word for word.
    static func account(
        id: String = "acc-card",
        name: String = "Карта",
        currency: String = "UZS",
        isHidden: Bool = false
    ) -> String {
        """
        {"id":"\(id)","name":"\(name)","kind":"card","currency":"\(currency)","openingBalanceMinor":0,\
        "openingDate":"2026-10-16","openingAt":"2026-10-16T05:12:40.118Z","isHidden":\(isHidden),"sortOrder":10,\
        "balanceMinor":12345600,"userId":"user-uuid"}
        """
    }

    /// `GET /api/accounts`: the accounts, hidden too, with the total and the rate.
    static func accounts(_ items: [String]) -> String {
        """
        {"success":true,"data":{"accounts":[\(items.joined(separator: ","))],"totalMinor":12345600,\
        "rate":{"rateMinor":1285000,"source":"cbu","date":"2026-10-16"},"missingRate":false},\
        "timestamp":"2026-10-29T10:00:00.000Z"}
        """
    }

    /// `POST /:id/restore` and `PUT /:id`: the record whole.
    static func one(_ record: String, message: String? = nil) -> String {
        let messageJSON = message.map { #","message":"\#($0)""# } ?? ""
        return #"{"success":true,"data":\#(record)\#(messageJSON),"timestamp":"2026-10-29T10:00:00.000Z"}"#
    }

    /// `DELETE /:id` (FT-105).
    static func deleted(_ id: String) -> String {
        """
        {"success":true,"data":{"message":"Transaction deleted successfully","id":"\(id)"},\
        "message":"Transaction deleted successfully","timestamp":"2026-10-29T10:00:00.000Z"}
        """
    }

    /// `handleControllerError` for a `NotFoundError('Transaction', id)`: what is not found in `context.resource` (#359).
    static func recordNotFound(_ id: String) -> String {
        """
        {"success":false,"error":{"code":"NOT_FOUND","message":"Transaction not found: \(id)",\
        "timestamp":"2026-10-29T10:00:00.000Z","context":{"resource":"transaction"}}}
        """
    }

    /// `PUT { categoryId }` with a category that is not the user's any more (`categoryCatalog.ts`).
    static func categoryNotFound(_ id: String) -> String {
        """
        {"success":false,"error":{"code":"NOT_FOUND","message":"Category not found: \(id)",\
        "timestamp":"2026-10-29T10:00:00.000Z","context":{"resource":"category"}}}
        """
    }

    /// A server before #359: the same 404 with no `context` — only the start of the message says what is not found.
    static func legacyNotFound(_ message: String) -> String {
        """
        {"success":false,"error":{"code":"NOT_FOUND","message":\(jsonString(message)),\
        "timestamp":"2026-10-29T10:00:00.000Z"}}
        """
    }

    /// A server after #359 whose message is worded otherwise: only `context.resource` decides.
    static func notFound(resource: String, message: String) -> String {
        """
        {"success":false,"error":{"code":"NOT_FOUND","message":\(jsonString(message)),\
        "timestamp":"2026-10-29T10:00:00.000Z","context":{"resource":\(jsonString(resource))}}}
        """
    }

    /// A string as JSON writes it, quotes included: a message with `"` or `\` stays valid JSON (#612).
    static func jsonString(_ text: String) -> String {
        // Encoding a String cannot fail; the fallback only keeps the helper total
        (try? JSONEncoder().encode(text)).flatMap { String(data: $0, encoding: .utf8) } ?? "\"\""
    }

    /// `notFoundHandler`: a route the server does not have.
    static let routeNotFound = """
        {"success":false,"error":"Route DELETE /api/transactions/x not found","code":"NOT_FOUND"}
        """

    static let categoryTypeMismatch = """
        {"success":false,"error":{"code":"VALIDATION_ERROR","message":"Category type does not match the record",\
        "timestamp":"2026-10-29T10:00:00.000Z"}}
        """
}

extension OfflineHarness {
    /// «Записи» over this copy (#483), on the harness's clock.
    @MainActor
    func makeList(
        calendar: Calendar = .current,
        wait: @escaping @Sendable (Duration) async -> Void = { _ in },
        keepsNotices: @escaping @MainActor () -> Bool = { false },
        feedback: @escaping @MainActor (FeedbackEvent) -> Void = { _ in },
        answer: @escaping @Sendable (Record) async -> CapturedRecord? = { _ in nil }
    ) -> RecordsList {
        let clock = queues.clock
        return RecordsList(
            copy: copy,
            now: { clock.now },
            calendar: calendar,
            wait: wait,
            keepsNotices: keepsNotices,
            feedback: feedback,
            answer: answer
        )
    }
}

extension RecordsList {
    /// The tab on screen or off the way `RootView.screenChanged` puts it (#284): `setOnScreen`, then `startRefresh`
    /// once the tab opened. The test waits for that very refresh; the screen does not.
    func rootViewChanged(onScreen: Bool) async {
        if setOnScreen(onScreen) {
            await startRefresh().value
        }
    }

    /// The titles of the rows, newest first.
    var titles: [String] {
        days.flatMap(\.rows).map(\.title)
    }
}
