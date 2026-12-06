import Foundation
import os

/// «Проверить» of Home (#657): what the automatic parsing wrote and nobody has looked at yet — records under a question
/// (`needsReview`, «!» in the rows) and new Apple Pay payments not looked at on this phone. One glance, «Ок» with a swipe or a fix in the
/// card, and the card of Home goes. Counted with Home's summary, off the main thread, from the copy on the phone.
struct HomeReview: Equatable, Sendable {
    /// Newest first, by day.
    let days: [RecordDay]
    let count: Int
    /// «Новые оплаты Apple Pay и записи под вопросом».
    let caption: String

    static let empty = HomeReview(days: [], count: 0, caption: "")

    var isEmpty: Bool { count == 0 }

    /// «Проверить · 3».
    var title: String { "\(Self.title) · \(count)" }

    static let title = "Проверить"
    static let hint = "Смахните вправо — «Ок». Коснитесь, чтобы поправить."
    static let doneTitle = "Всё проверено"
    static let doneText = "Здесь появятся новые оплаты Apple Pay и записи под вопросом"

    /// A new Apple Pay payment stays «new» this long: one never looked at leaves by itself.
    static let paymentWindow: TimeInterval = 30 * 24 * 3600
    static let applePay = "apple_pay"

    /// The records of the copy to look at: «?» whatever their age, and Apple Pay payments written since `seen.since`
    /// and in the last `paymentWindow`, not looked at. Deleted and archived ones never.
    static func make(
        _ records: [CopyRecord],
        categories: [CopyCategory],
        accounts: [CopyAccount],
        seen: ReviewSeen,
        now: Date,
        calendar: Calendar
    ) -> HomeReview {
        let newSince = max(seen.since, Int(now.timeIntervalSince1970 - paymentWindow))
        var found: [CopyRecord] = []
        var payments = 0
        var unsure = 0
        for record in records where record.isShownInHistory {
            if record.needsReview {
                unsure += 1
            } else if isNewPayment(record, since: newSince, seen: seen) {
                payments += 1
            } else {
                continue
            }
            found.append(record)
        }
        guard !found.isEmpty else { return .empty }
        let byId = Dictionary(categories.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let names = Dictionary(accounts.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        let items = found
            .map { Record(copy: $0, category: $0.categoryId.flatMap { byId[$0] }) }
            .sorted { $0.precedes($1) }
            .map { RecordDays.item(for: $0, accountNames: names, calendar: calendar) }
        return HomeReview(
            days: RecordDays.grouped(items, now: now, calendar: calendar, lastDayComplete: true, usdRateMinor: nil),
            count: found.count,
            caption: caption(payments: payments, unsure: unsure)
        )
    }

    /// The same without a record «Ок» took away a moment ago: the row goes at once, the count with it.
    func without(_ ids: Set<String>) -> HomeReview {
        guard !ids.isEmpty else { return self }
        let days = days.compactMap { day -> RecordDay? in
            let rows = day.rows.filter { !ids.contains($0.id) }
            return rows.isEmpty ? nil : RecordDay(id: day.id, title: day.title, total: nil, rows: rows)
        }
        let count = days.reduce(0) { $0 + $1.rows.count }
        return count == 0 ? .empty : HomeReview(days: days, count: count, caption: caption)
    }

    private static func isNewPayment(_ record: CopyRecord, since: Int, seen: ReviewSeen) -> Bool {
        guard record.source == applePay, !seen.ids.contains(record.id),
              let written = record.createdAt.flatMap(ServerMoment.second) else { return false }
        return written >= since
    }

    private static func caption(payments: Int, unsure: Int) -> String {
        switch (payments > 0, unsure > 0) {
        case (true, true): "Новые оплаты Apple Pay и записи под вопросом"
        case (true, false): "Новые оплаты Apple Pay"
        default: "Записи под вопросом: проверьте категорию"
        }
    }
}

/// What this phone looked at in «Проверить» (#657), for one account: since when payments count as new, and the Apple
/// Pay payments taken away by «Ок» or an edit. «?» is the server's own mark and is not kept here.
struct ReviewSeen: Codable, Equatable, Sendable {
    /// The account whose copy it is; another account starts anew.
    let owner: String
    /// Whole seconds since 1970: payments written before are not new — the history of the first load stays out.
    let since: Int
    var ids: Set<String>

    /// At most so many ids are kept: the oldest go — far older than `paymentWindow` by then.
    static let limit = 2_000
}

/// Where «Проверить» keeps `ReviewSeen` between launches.
protocol ReviewMemory: Sendable {
    /// The memory of `owner`; begins now for an account met for the first time.
    func seen(owner: String, now: Date) -> ReviewSeen
    /// A payment looked at: «Ок», or an edit of it anywhere.
    func markSeen(_ id: String)
}

/// `UserDefaults` of the app: ids and a moment, no money and no notes. An array keeps the order the ids came in.
struct DefaultsReviewMemory: ReviewMemory, @unchecked Sendable {
    // UserDefaults is thread-safe; the value is one key, written whole
    private static let key = "homeReview.seen"

    private struct Stored: Codable {
        let owner: String
        let since: Int
        var ids: [String]
    }

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func seen(owner: String, now: Date) -> ReviewSeen {
        if let stored = read(), stored.owner == owner {
            return ReviewSeen(owner: owner, since: stored.since, ids: Set(stored.ids))
        }
        let fresh = Stored(owner: owner, since: Int(now.timeIntervalSince1970), ids: [])
        write(fresh)
        return ReviewSeen(owner: owner, since: fresh.since, ids: [])
    }

    func markSeen(_ id: String) {
        guard var stored = read(), !stored.ids.contains(id) else { return }
        stored.ids.append(id)
        if stored.ids.count > ReviewSeen.limit {
            stored.ids.removeFirst(stored.ids.count - ReviewSeen.limit)
        }
        write(stored)
    }

    private func read() -> Stored? {
        defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(Stored.self, from: $0) }
    }

    private func write(_ stored: Stored) {
        if let data = try? JSONEncoder().encode(stored) {
            defaults.set(data, forKey: Self.key)
        }
    }
}

/// Kept in memory only: the screenshots, the tests, and Home before the app's memory is given.
final class KeptReviewMemory: ReviewMemory {
    private let kept = OSAllocatedUnfairLock<ReviewSeen?>(initialState: nil)
    private let since: Int?

    /// `since`: payments count as new from then on; `nil` — from the first count.
    init(since: Int? = nil) {
        self.since = since
    }

    func seen(owner: String, now: Date) -> ReviewSeen {
        kept.withLock { [since] kept in
            if let seen = kept, seen.owner == owner { return seen }
            let fresh = ReviewSeen(owner: owner, since: since ?? Int(now.timeIntervalSince1970), ids: [])
            kept = fresh
            return fresh
        }
    }

    func markSeen(_ id: String) {
        kept.withLock { $0?.ids.insert(id) }
    }
}
