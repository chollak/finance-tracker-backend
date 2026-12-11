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
    /// Why each row is here, by record id (#715): the «!» alone did not say it.
    var reasons: [String: Reason] = [:]
    /// Two rows and more of one merchant (roadmap №3): «Ок» for all of them at once, the largest first.
    var merchants: [MerchantGroup] = []

    /// The rows of one merchant (or one note), with the category the last of them got.
    struct MerchantGroup: Equatable, Sendable, Identifiable {
        let id: String
        let name: String
        let category: String?
        let ids: [String]
        /// The merchant the rows share; `nil` — grouped by their note, no rule «магазин → категория» for it (#918).
        var merchant: String? = nil

        /// «4 записи · Продукты».
        var caption: String {
            [WrittenText.records(ids.count), category].compactMap { $0 }.joined(separator: " · ")
        }
    }

    /// Why a record is in «Проверить».
    enum Reason: Equatable, Sendable {
        /// An Apple Pay payment under «!»: its card has no account on this phone, so the server took the default one.
        case accountGuessed
        /// «!» of a phrase: the parse was unsure — the category, the amount or the account.
        case unsure
        /// A new Apple Pay payment, nothing doubtful: one look.
        case newPayment

        var text: String {
            switch self {
            case .accountGuessed: "Счёт выбран сам: карта не связана со счётом"
            case .unsure: "Не уверен в разборе: проверьте категорию и сумму"
            case .newPayment: "Новая оплата Apple Pay"
            }
        }

        var isQuestion: Bool { self != .newPayment }
    }

    static let empty = HomeReview(days: [], count: 0, caption: "")

    /// Some payment is here because its card has no account (#715): the screen offers to link the cards.
    var hasGuessedAccounts: Bool { reasons.values.contains(.accountGuessed) }

    var isEmpty: Bool { count == 0 }

    /// «Проверить · 3».
    var title: String { "\(Self.title) · \(count)" }

    /// «Проверить 3 записи»: the line of «Нужно внимание» (#815).
    var line: String {
        "\(Self.title) \(count) \(RussianPlural.form(count, one: "запись", few: "записи", many: "записей"))"
    }

    static let title = "Проверить"
    static let hint = "Нажмите ✓ или смахните вправо — «Ок». Коснитесь записи, чтобы поправить."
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
        var reasons: [String: Reason] = [:]
        var payments = 0
        var unsure = 0
        for record in records where record.isShownInHistory {
            if record.needsReview {
                unsure += 1
                // A payment's «!» is the account (`recordPayment`: `reviewUnlessNamed`); its category is the merchant's
                reasons[record.id] = record.source == applePay ? .accountGuessed : .unsure
            } else if isNewPayment(record, since: newSince, seen: seen) {
                payments += 1
                reasons[record.id] = .newPayment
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
            caption: caption(payments: payments, unsure: unsure),
            reasons: reasons,
            merchants: merchants(found, categories: byId)
        )
    }

    /// The rows of one merchant, two and more; the newest record names the group.
    static func merchants(_ records: [CopyRecord], categories: [String: CopyCategory]) -> [MerchantGroup] {
        var groups: [String: [CopyRecord]] = [:]
        var order: [String] = []
        for record in records {
            let merchant = (record.merchant ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let label = merchant.isEmpty ? record.description.trimmingCharacters(in: .whitespacesAndNewlines) : merchant
            guard !label.isEmpty else { continue }
            let key = label.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
            if groups[key] == nil { order.append(key) }
            groups[key, default: []].append(record)
        }
        return order.compactMap { key -> MerchantGroup? in
            guard let list = groups[key], list.count > 1 else { return nil }
            let sorted = list.sorted { ($0.date, $0.createdAt ?? "") > ($1.date, $1.createdAt ?? "") }
            let newest = sorted[0]
            let merchant = (newest.merchant ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return MerchantGroup(
                id: key, name: merchant.isEmpty ? newest.description.trimmingCharacters(in: .whitespacesAndNewlines) : merchant,
                category: newest.categoryId.flatMap { categories[$0]?.name }, ids: sorted.map(\.id),
                merchant: merchant.contains(where: \.isLetter) ? merchant : nil
            )
        }
        .sorted { ($0.ids.count, $1.name) > ($1.ids.count, $0.name) }
    }

    /// The same without a record «Ок» took away a moment ago: the row goes at once, the count with it.
    func without(_ ids: Set<String>) -> HomeReview {
        guard !ids.isEmpty else { return self }
        let days = days.compactMap { day -> RecordDay? in
            let rows = day.rows.filter { !ids.contains($0.id) }
            return rows.isEmpty ? nil : RecordDay(id: day.id, title: day.title, total: nil, rows: rows)
        }
        let count = days.reduce(0) { $0 + $1.rows.count }
        let merchants = merchants.compactMap { group -> MerchantGroup? in
            let left = group.ids.filter { !ids.contains($0) }
            return left.count > 1
                ? MerchantGroup(id: group.id, name: group.name, category: group.category, ids: left, merchant: group.merchant)
                : nil
        }
        return count == 0 ? .empty : HomeReview(
            days: days, count: count, caption: caption, reasons: reasons.filter { !ids.contains($0.key) },
            merchants: merchants
        )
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
        default: "Записи под вопросом"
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
    /// An Apple Pay payment looked at: «Ок», or an edit of it anywhere. `true` — it was not looked at before.
    @discardableResult
    func markSeen(_ id: String) -> Bool
    /// An edit marked the payment looked at and then did not go into the queue (#674): it is new again.
    func forget(_ id: String)
}

/// The marks «просмотрено» the edits of a payment hold while they go into the queue (#679). Two edits of one payment at
/// once: the first marks it, the second finds it marked; should the first fail after the second went in, the mark is
/// the second's too and stays. It goes only when the edits that placed it all failed.
struct SeenMarkHolds {
    private struct Hold {
        var editing: Int
        /// The first of these edits marked the payment: it was not looked at before them.
        let placed: Bool
        var wentIn: Bool
    }

    private var holds: [String: Hold] = [:]

    /// An edit of `id` begins; `placed` — it marked the payment looked at just now.
    mutating func begin(_ id: String, placed: Bool) {
        if var hold = holds[id] {
            hold.editing += 1
            holds[id] = hold
        } else {
            holds[id] = Hold(editing: 1, placed: placed, wentIn: false)
        }
    }

    /// The edit ended, in the queue or not. `true` — the mark is to go: the last of the edits running together is over,
    /// they placed it, and none of them went in.
    mutating func end(_ id: String, wentIn: Bool) -> Bool {
        guard var hold = holds[id] else { return false }
        hold.editing -= 1
        hold.wentIn = hold.wentIn || wentIn
        guard hold.editing == 0 else {
            holds[id] = hold
            return false
        }
        holds[id] = nil
        return hold.placed && !hold.wentIn
    }
}

/// `UserDefaults` of the app: ids and a moment, no money and no notes. An array keeps the order the ids came in.
///
/// Read from `UserDefaults` once, then kept in memory (#674): Home asks for it on every read of the copy, on the main
/// thread, and decoding up to `ReviewSeen.limit` ids each time is what a frame cannot afford.
final class DefaultsReviewMemory: ReviewMemory, @unchecked Sendable {
    private static let key = "homeReview.seen"

    private struct Stored: Codable, Sendable {
        let owner: String
        let since: Int
        var ids: [String]

        var seen: ReviewSeen { ReviewSeen(owner: owner, since: since, ids: Set(ids)) }
    }

    /// The memory as last read or written; `nil` — not read yet.
    private struct Cache: Sendable {
        var stored: Stored?
        var seen: ReviewSeen?
    }

    // UserDefaults is thread-safe; the cache and each write go under the lock, so two writes never interleave
    private let defaults: UserDefaults
    private let cache = OSAllocatedUnfairLock<Cache?>(initialState: nil)

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func seen(owner: String, now: Date) -> ReviewSeen {
        cache.withLock { cache in
            var current = cache ?? load()
            defer { cache = current }
            if let seen = current.seen, seen.owner == owner { return seen }
            let fresh = Stored(owner: owner, since: Int(now.timeIntervalSince1970), ids: [])
            current = save(fresh)
            return fresh.seen
        }
    }

    @discardableResult
    func markSeen(_ id: String) -> Bool {
        change { stored in
            guard !stored.ids.contains(id) else { return false }
            stored.ids.append(id)
            if stored.ids.count > ReviewSeen.limit {
                stored.ids.removeFirst(stored.ids.count - ReviewSeen.limit)
            }
            return true
        }
    }

    func forget(_ id: String) {
        change { stored in
            guard let index = stored.ids.firstIndex(of: id) else { return false }
            stored.ids.remove(at: index)
            return true
        }
    }

    /// `body` changes the memory of the account read last; `true` — changed, then written.
    private func change(_ body: @Sendable (inout Stored) -> Bool) -> Bool {
        cache.withLock { cache in
            var current = cache ?? load()
            defer { cache = current }
            guard var stored = current.stored, body(&stored) else { return false }
            current = save(stored)
            return true
        }
    }

    private func load() -> Cache {
        let stored = defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(Stored.self, from: $0) }
        return Cache(stored: stored, seen: stored?.seen)
    }

    private func save(_ stored: Stored) -> Cache {
        if let data = try? JSONEncoder().encode(stored) {
            defaults.set(data, forKey: Self.key)
        }
        return Cache(stored: stored, seen: stored.seen)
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

    @discardableResult
    func markSeen(_ id: String) -> Bool {
        kept.withLock { $0?.ids.insert(id).inserted ?? false }
    }

    func forget(_ id: String) {
        kept.withLock { _ = $0?.ids.remove(id) }
    }
}
