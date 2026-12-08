import Foundation

/// Which Kapelka account each card of a statement goes to, by the card's last four digits (#628): chosen once on the
/// first load, offered by itself on the next. Only on this phone (`UserDefaults`); no card number is kept, only its last
/// four digits, as the statement gives them.
final class StatementCardMemory: @unchecked Sendable {
    private static let key = "statementCards"

    private let defaults: UserDefaults
    private let lock = NSLock()

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    /// The account remembered for the card.
    func account(for card: String) -> String? {
        lock.withLock { load()[card] }
    }

    /// Keeps these choices; the other cards stay as they were.
    func remember(_ choices: [String: String]) {
        lock.withLock {
            let next = load().merging(choices) { _, new in new }
            defaults.set(next, forKey: Self.key)
        }
    }

    /// The remembered accounts of `cards` that can still take a statement — the user's visible accounts in сум, of
    /// `usable`. An account deleted, hidden or of another sign-in since is not offered: the card asks again.
    func choices(for cards: [String], usable: Set<String>) -> [String: String] {
        let remembered = lock.withLock { load() }
        return cards.reduce(into: [:]) { choices, card in
            if let account = remembered[card], usable.contains(account) {
                choices[card] = account
            }
        }
    }

    private static let reviewKey = "statementLastReview"

    /// The last «Проверить» that went through (#897): the weekly reminder waits a week after it.
    var lastReview: Date? {
        defaults.object(forKey: Self.reviewKey) as? Date
    }

    func reviewed(at date: Date) {
        defaults.set(date, forKey: Self.reviewKey)
    }

    private func load() -> [String: String] {
        defaults.dictionary(forKey: Self.key)?.compactMapValues { $0 as? String } ?? [:]
    }
}
