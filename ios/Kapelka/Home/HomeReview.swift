import Foundation
import os

/// «Проверить» of Home (#657, #920): only what the app is not sure of — records under a question (`needsReview`, «!» in
/// the rows). The server puts «!» on a phrase it was unsure of, on a card payment whose category is a guess, whose
/// account its card does not name, or whose amount the phone chose (a transit tap) — and not on a payment like one the
/// user already looked at (the same merchant, account, amount and category). A payment with nothing doubtful is not
/// here: «Ок» with a swipe or a fix in the card teaches the next ones. Counted with Home's summary, off the main thread,
/// from the copy on the phone.
struct HomeReview: Equatable, Sendable {
    /// Newest first, by day.
    let days: [RecordDay]
    let count: Int
    /// «Оплаты и записи, в которых я не уверен».
    let caption: String
    /// Why each row is here, by record id (#715): the «!» alone did not say it.
    var reasons: [String: Reason] = [:]
    /// Why a record is in «Проверить» (#920): in the words of the cause.
    enum Reason: Hashable, Sendable {
        /// A transit tap Wallet gave no amount for, written with the fare of the settings before #986.
        case fare
        /// Apple Pay gave no amount (#986): written with 0, the user fills it in.
        case noAmount
        /// Wallet's amount was in another currency (#986): written with 0, the user writes it in сум.
        case foreignCurrency
        /// An Apple Pay payment under «!»: the category is a guess or the account was taken for its card.
        case payment
        /// «!» of a phrase: the parse was unsure — the category, the amount or the account.
        case unsure

        var text: String {
            switch self {
            case .fare: "Сумма проезда из настроек — подтвердите один раз"
            case .noAmount: "Apple Pay не прислал сумму — впишите её"
            case .foreignCurrency: "Валюта не UZS — впишите сумму в сумах"
            case .payment: "Проверьте категорию и счёт — запомню на следующий раз"
            case .unsure: "Не уверен в разборе: проверьте категорию и сумму"
            }
        }
    }

    static let empty = HomeReview(days: [], count: 0, caption: "")

    /// The one reason of every row, said once over the list (#968, design-skills audit): the same orange line under each
    /// row was noise and cut the caption to «Перевод с к…». `nil` when the rows are here for different reasons.
    var sharedReason: Reason? {
        let distinct = Set(reasons.values)
        guard count > 1, reasons.count == count, distinct.count == 1 else { return nil }
        return distinct.first
    }

    /// Some card payment is here (#715): the screen offers to link the cards that have no account.
    var hasPayments: Bool { reasons.values.contains { $0 != .unsure } }

    var isEmpty: Bool { count == 0 }

    /// «Проверить · 3».
    var title: String { "\(Self.title) · \(count)" }

    /// «Проверить 3 записи»: the line of «Нужно внимание» (#815).
    var line: String {
        "\(Self.title) \(count) \(RussianPlural.form(count, one: "запись", few: "записи", many: "записей"))"
    }

    static let title = "Проверить"
    static let doneTitle = "Всё проверено"
    static let doneText = "Здесь появятся записи, в которых я не уверен"

    static let applePay = "apple_pay"

    /// The records of the copy to look at: «!» whatever their age (#920); deleted and archived ones never. `seen` is no
    /// longer read: a payment without «!» is not asked about.
    static func make(
        _ records: [CopyRecord],
        categories: [CopyCategory],
        accounts: [CopyAccount],
        seen: ReviewSeen,
        now: Date,
        calendar: Calendar
    ) -> HomeReview {
        var found: [CopyRecord] = []
        var reasons: [String: Reason] = [:]
        var payments = 0
        var unsure = 0
        for record in records where record.isShownInHistory && record.needsReview {
            if record.source == applePay {
                payments += 1
                reasons[record.id] = paymentReason(record)
            } else {
                unsure += 1
                reasons[record.id] = .unsure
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
            reasons: reasons
        )
    }

    /// Why an Apple Pay payment is here: written with 0 (#986) — by the note the server gave it —, the fare of the old
    /// app, or a guess of its category or account.
    static func paymentReason(_ record: CopyRecord) -> Reason {
        if record.amountMinor == 0 {
            return record.description.hasPrefix(foreignNote) ? .foreignCurrency : .noAmount
        }
        return record.merchant == Payment.transitMerchant ? .fare : .payment
    }

    /// The first words of the server's note of a payment in another currency (`PENDING_NOTE_FOREIGN`, #986).
    static let foreignNote = "Валюта не UZS"

    /// The same without a record «Ок» took away a moment ago: the row goes at once, the count with it.
    func without(_ ids: Set<String>) -> HomeReview {
        guard !ids.isEmpty else { return self }
        let days = days.compactMap { day -> RecordDay? in
            let rows = day.rows.filter { !ids.contains($0.id) }
            return rows.isEmpty ? nil : RecordDay(id: day.id, title: day.title, total: nil, rows: rows)
        }
        let count = days.reduce(0) { $0 + $1.rows.count }
        return count == 0 ? .empty : HomeReview(
            days: days, count: count, caption: caption, reasons: reasons.filter { !ids.contains($0.key) }
        )
    }

    private static func caption(payments: Int, unsure: Int) -> String {
        switch (payments > 0, unsure > 0) {
        case (true, true): "Оплаты и записи, в которых я не уверен"
        case (true, false): "Оплаты, в которых я не уверен"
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

    /// At most so many ids are kept: the oldest go — ids of payments long looked at.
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
