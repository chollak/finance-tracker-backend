import Foundation

/// A record the phone sends ready (#655): a quick chip of a frequent expense, «Повторить» of a record (#663). Every
/// field is the user's choice from the copy, so it goes out as fields to `POST /api/quick-capture/record` and is written exactly as it came — never as a
/// phrase to parse. It waits in the queue with the phrases and payments, with their `clientId` repeats.
struct ReadyRecord: Codable, Equatable, Sendable {
    let amountMinor: Int
    /// `UZS` or `USD`.
    let currency: String
    let type: Record.Kind
    let categoryId: String
    /// May be empty.
    let note: String
    /// None: the server takes the default account of the currency.
    let accountId: String?
    /// The category's name when it was tapped: the line of the queue's rows and the bar say it without the copy.
    let categoryName: String
    /// The merchant of the record «Повторить» repeats (#663): «KORZINKA 24» of an Apple Pay payment. A chip has none;
    /// a capture queued before #663 reads without it.
    var merchant: String? = nil
    /// `YYYY-MM-DD`: the record's day, sent as `date` (#720) — a part of a split record keeps the record's day. `nil` —
    /// the day of the tap.
    var date: String? = nil

    /// «Кофе · 25 000 сум»: the note, else the merchant, else the category, and the amount without a sign.
    var line: String {
        let name = !note.isEmpty ? note : merchant ?? categoryName
        return "\(name) · \(MoneyText.format(minor: amountMinor, currency: currency))"
    }
}

extension Capture {
    /// A phrase typed or said: not a payment from Wallet, not a ready record — the card «Последняя фраза» is of them.
    var isPhrase: Bool { payment == nil && record == nil }
}

extension CopyRecord {
    /// The id of a ready record still in the queue, laid over the copy (`ReadyRecordsOverlay`): never a server id.
    static func queuedId(_ clientId: UUID) -> String {
        "\(queuedPrefix)\(clientId.uuidString.lowercased())"
    }

    static let queuedPrefix = "queued:"

    /// The `clientId` of a ready record shown before the server has it.
    static func queuedClientId(_ id: String) -> UUID? {
        guard id.hasPrefix(queuedPrefix) else { return nil }
        return UUID(uuidString: String(id.dropFirst(queuedPrefix.count)))
    }
}

/// The ready records waiting in the queue, laid over the copy (#655): a chip tapped without a connection is in the
/// balances and the list at once, as the edits are (раздел 3). The server's answer puts the real record in the copy
/// (`QueueCopyHooks.captured`) and the capture stops waiting — the overlay drops it in the same read.
enum ReadyRecordsOverlay {
    /// What waits: pending and «Не уходит» (the server may have written it). A refused one wrote nothing; one taken
    /// back (`Capture.undone`) goes only to be deleted.
    static func waiting(_ captures: [Capture]) -> [Capture] {
        captures.filter { $0.record != nil && !$0.undone && ($0.state == .pending || $0.state == .stuck) }
    }

    /// `records(_:)` without those the copy holds already: a synchronisation may bring the server's record with the
    /// chip's `clientId` before the queue hears the answer, and Home must not count it twice.
    static func records(_ captures: [Capture], besides copy: [CopyRecord]) -> [CopyRecord] {
        guard !captures.isEmpty else { return [] }
        let inCopy = Set(copy.lazy.compactMap { $0.clientId?.lowercased() })
        return records(captures.filter { !inCopy.contains($0.clientId.uuidString.lowercased()) })
    }

    /// The records of `waiting` as the copy would hold them, dated by the day of the tap in Tashkent, as the server
    /// dates them (FT-175).
    static func records(_ captures: [Capture]) -> [CopyRecord] {
        captures.compactMap { capture in
            guard let record = capture.record else { return nil }
            let moment = ServerTime.string(capture.capturedAt)
            return CopyRecord(
                id: CopyRecord.queuedId(capture.clientId), amountMinor: record.amountMinor, type: record.type,
                semanticType: record.type.rawValue, needsReview: false, description: record.note,
                date: record.date ?? TashkentDay.of(capture.capturedAt), merchant: record.merchant, categoryId: record.categoryId,
                accountId: record.accountId, currency: record.currency, source: "ios_shortcut",
                clientId: capture.clientId.uuidString.lowercased(), isArchived: false, createdAt: moment,
                updatedAt: moment, deletedAt: nil, seq: 0
            )
        }
    }
}

/// The day of a moment on the server's calendar (Tashkent), `YYYY-MM-DD`: how it dates a record and counts «30 days».
enum TashkentDay {
    static func of(_ moment: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = MonthRange.serverZone
        return RecordsIndex.day(of: moment, calendar: calendar)
    }
}
