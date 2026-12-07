import Foundation

/// One Wallet card, the Kapelka account its payments go to (empty — none) and its currency, for a Wallet amount that
/// names none: one automation serves several cards, so its own «Валюта» cannot tell a dollar card from a сум one.
struct CardAccount: Codable, Equatable, Identifiable, Sendable {
    let card: String

    /// No account goes with its payments (#715): none chosen, or a hidden one — the server takes the default one and
    /// puts «!» on the payment.
    var isUnlinked: Bool {
        account.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isAccountHidden
    }

    /// The account's name: what goes to the server as `accountName`.
    var account: String
    /// The id of the account chosen from the server's list (#415): by it a rename on the server is seen. `nil` for a
    /// name typed by hand — in a build before #415, or while the list was away — until the list finds its account.
    var accountId: String?
    /// `true` — the account is hidden in the Mini App (#415): its name stays here for the settings, but does not go
    /// with a payment. Absent otherwise, and in every mapping saved before.
    private(set) var accountHidden: Bool?
    /// The account's currency, `UZS` or `USD`, as the list said when the account was chosen or last read (#433): the
    /// settings warn about a card in another currency without the list too. `nil` — a name typed by hand, a mapping
    /// saved before #433, or the server did not say.
    var accountCurrency: String?
    /// `nil` — «Как в сумме»: an amount without a code takes the currency chosen in the automation
    /// (`PaymentRecorder`). A mapping saved before FT-179's review has none either.
    var currency: PaymentCurrency?

    var id: String { card }

    /// The name is on the phone but is not sent: the account is hidden.
    var isAccountHidden: Bool { accountHidden == true }

    init(
        card: String,
        account: String,
        accountId: String? = nil,
        accountHidden: Bool = false,
        accountCurrency: String? = nil,
        currency: PaymentCurrency? = nil
    ) {
        self.card = card
        self.account = account
        self.accountId = accountId
        self.accountHidden = accountHidden ? true : nil
        self.accountCurrency = accountCurrency
        self.currency = currency
    }
}

enum CardAccountError: Error, Equatable {
    /// The account's name of this card is longer than the server takes.
    case tooLong(String)
}

/// Wallet cards → Kapelka accounts (FT-179), in the app's `UserDefaults`. A card appears by itself with its first
/// payment; its account is chosen in the settings from the server's accounts (#415, `CardAccountsForm`) and kept as
/// the account's name with its id — typed by hand only while the list is away. The server takes the name only as an
/// account's whole name (`docs/QUICK_CAPTURE_API.md`, «What is written»), otherwise the default account and «Нужно
/// проверить»; the id never leaves the phone. A mapping of a build before #415 has no ids and reads as it is.
final class CardAccountStore: @unchecked Sendable {
    /// The server's limit on `accountName`.
    static let accountLimit = 100

    private static let key = "cardAccounts"
    /// «Проезд без суммы» (#734): the fare in whole сум a transit tap without an amount is written with; 0 — not
    /// written, it stays on the phone. The settings write it through `@AppStorage` under the same key.
    static let transitFareKey = "transitFareSum"
    /// Tashkent's metro and bus by card, 2026-12 (TBC: «2,500.00 UZS», «Avtomatlashtirilgan T»).
    static let defaultTransitFareSum = 2_500
    /// When the settings last read the accounts from the server (#433).
    private static let serverReadKey = "cardAccounts.serverReadAt"

    private let defaults: UserDefaults
    // UserDefaults is thread-safe; the lock keeps «read, change, write» whole between a payment and the settings
    private let lock = NSLock()

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    /// The fare of «Проезд без суммы» in hundredths of a сум; `nil` — turned off.
    var transitFareMinor: Int? {
        let sum = defaults.object(forKey: Self.transitFareKey) as? Int ?? Self.defaultTransitFareSum
        return sum > 0 ? sum * 100 : nil
    }

    /// In the order the cards first paid.
    var cards: [CardAccount] {
        lock.withLock { load() }
    }

    /// A payment of this card came: a card not seen before is added without an account.
    func noticed(_ card: String?) {
        guard let card = Payment.tidy(card) else { return }
        lock.withLock {
            var cards = load()
            guard !cards.contains(where: { $0.card == card }) else { return }
            cards.append(CardAccount(card: card, account: ""))
            store(cards)
        }
    }

    /// The account to send with this card's payment; `nil` — none, or its account is hidden: the server would not
    /// take a hidden account's name, and after a rename the saved name may be another account's by now.
    func account(for card: String) -> String? {
        guard let card = Payment.tidy(card), let saved = cards.first(where: { $0.card == card }) else { return nil }
        let account = saved.account.trimmingCharacters(in: .whitespacesAndNewlines)
        return account.isEmpty || saved.isAccountHidden ? nil : account
    }

    /// The currency of this card's payments when Wallet's amount names none; `nil` — not chosen.
    func currency(for card: String) -> PaymentCurrency? {
        guard let card = Payment.tidy(card) else { return nil }
        return cards.first { $0.card == card }?.currency
    }

    // MARK: - Learning a card's account (#717)

    private static let paymentsKey = "cardAccounts.payments"
    /// At most so many payments are kept: the oldest go; «Проверить» looks at the last weeks.
    static let paymentsLimit = 500

    /// A payment of an unlinked card went into the queue: its card is kept by the payment's `clientId`, so that the
    /// account the user confirms for it later links the card (`learn`).
    func rememberPayment(_ clientId: UUID, card: String?) {
        guard let card = Payment.tidy(card), cards.first(where: { $0.card == card })?.isUnlinked ?? true else { return }
        lock.withLock {
            var pairs = (defaults.array(forKey: Self.paymentsKey) as? [[String]]) ?? []
            pairs.removeAll { $0.first == clientId.uuidString }
            pairs.append([clientId.uuidString, card])
            if pairs.count > Self.paymentsLimit { pairs.removeFirst(pairs.count - Self.paymentsLimit) }
            defaults.set(pairs, forKey: Self.paymentsKey)
        }
    }

    /// The card of a payment `rememberPayment` kept; `nil` — not kept or its card was linked then.
    func card(ofPayment clientId: UUID) -> String? {
        let pairs = (defaults.array(forKey: Self.paymentsKey) as? [[String]]) ?? []
        return pairs.last { $0.first == clientId.uuidString }.flatMap { $0.count > 1 ? $0[1] : nil }
    }

    /// The user confirmed `account` for a payment of `card` — «Ок» in «Проверить», or the account chosen in its card:
    /// a card still without an account takes it, so its next payments go there without «!». A card linked already, or
    /// to a hidden account, is left as the settings have it. `true` — linked now.
    @discardableResult
    func learn(card: String, account: CopyAccount) -> Bool {
        guard !account.isHidden, account.name.count <= Self.accountLimit else { return false }
        return lock.withLock {
            var cards = load()
            guard let index = cards.firstIndex(where: { $0.card == card }) else {
                cards.append(CardAccount(card: card, account: account.name, accountId: account.id,
                                         accountCurrency: account.currency))
                store(cards)
                return true
            }
            guard cards[index].account.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
            cards[index] = CardAccount(
                card: card, account: account.name, accountId: account.id, accountCurrency: account.currency,
                currency: cards[index].currency
            )
            store(cards)
            return true
        }
    }

    /// The settings' «Сохранить»: the cards shown, as edited, and the cards swiped away. A card that came while the
    /// settings were open keeps its place. Nothing is written when one name is too long.
    func save(_ edits: [CardAccount], removing removed: Set<String>) throws(CardAccountError) {
        try Self.check(edits)
        let edited = Dictionary(edits.map { ($0.card, $0) }) { _, last in last }
        lock.withLock {
            let cards = load()
                .filter { !removed.contains($0.card) }
                .map { stored -> CardAccount in
                    guard let edit = edited[stored.card] else { return stored }
                    let account = edit.account.trimmingCharacters(in: .whitespacesAndNewlines)
                    return CardAccount(
                        card: stored.card,
                        account: account,
                        accountId: account.isEmpty ? nil : edit.accountId,
                        accountHidden: !account.isEmpty && edit.isAccountHidden,
                        accountCurrency: account.isEmpty ? nil : edit.accountCurrency,
                        currency: edit.currency
                    )
                }
            store(cards)
        }
    }

    /// The settings read the accounts from the server (#415) at `readAt`: a card follows its account by the id —
    /// renamed on the server, the next payment goes with the new name — and a name typed by hand that is an account's
    /// whole name gets its id. A card whose account is hidden is marked, and its name is not sent until the account is
    /// visible again; one whose account is not there stays as saved. The settings say both (`CardAccountChoice`).
    /// The time is kept: a copy synchronised before it is older than what the cards follow now
    /// (`reconcile(withCopy:syncedAt:)`).
    func reconcile(with accounts: [RecordAccount], readAt: Date = Date()) {
        lock.withLock {
            reconcileLocked(with: accounts)
            let last = defaults.object(forKey: Self.serverReadKey) as? Date
            defaults.set(max(last ?? readAt, readAt), forKey: Self.serverReadKey)
        }
    }

    /// The copy's accounts, read by «Записи», «Главная» and the card of «Записать» (#433), as of the copy's last whole
    /// synchronisation `syncedAt`. The cards follow them only when that synchronisation ended after the settings last
    /// read the server: an older copy would take a card back to an old name, which may be another account's by now
    /// (the review of #545). A copy without a whole synchronisation — none yet, a first load cut short, erased — has
    /// no age to compare, and changes nothing.
    func reconcile(withCopy accounts: [RecordAccount], syncedAt: Date?) {
        guard let syncedAt else { return }
        lock.withLock {
            if let read = defaults.object(forKey: Self.serverReadKey) as? Date, syncedAt <= read { return }
            reconcileLocked(with: accounts)
        }
    }

    private func reconcileLocked(with accounts: [RecordAccount]) {
        let cards = load()
        let reconciled = cards.map { CardAccountChoice.resolve($0, in: accounts).card }
        guard reconciled != cards else { return }
        store(reconciled)
    }

    /// Before anything of the settings is written: an account's name the server would refuse.
    static func check(_ edits: [CardAccount]) throws(CardAccountError) {
        let long = edits.first { $0.account.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > accountLimit }
        if let long { throw .tooLong(long.card) }
    }

    /// A mapping that does not decode is moved aside under its own key, not written over by the next card: it can
    /// still be read back by hand.
    private func load() -> [CardAccount] {
        guard let data = defaults.data(forKey: Self.key) else { return [] }
        if let cards = try? JSONDecoder().decode([CardAccount].self, from: data) { return cards }
        defaults.set(data, forKey: "\(Self.key).unreadable-\(Int(Date().timeIntervalSince1970))")
        defaults.removeObject(forKey: Self.key)
        return []
    }

    private func store(_ cards: [CardAccount]) {
        guard let data = try? JSONEncoder().encode(cards) else { return }
        defaults.set(data, forKey: Self.key)
    }
}
