import Foundation

/// What the user said of a regular payment (#719, roadmap №2): «Это не регулярный» — not listed, not in «Скоро», no
/// reminder; «Напоминать» off — listed, no reminder. Kept on the phone only: the payments are found on the phone too.
struct RegularChoices: Equatable, Sendable {
    var dismissed: Set<String> = []
    var muted: Set<String> = []

    func shows(_ payment: RegularPayment) -> Bool { !dismissed.contains(payment.id) }
    func reminds(_ payment: RegularPayment) -> Bool { shows(payment) && !muted.contains(payment.id) }
}

protocol RegularChoicesMemory: AnyObject, Sendable {
    func read() -> RegularChoices
    func dismiss(_ id: String)
    func setReminds(_ id: String, _ reminds: Bool)
}

/// In `UserDefaults`.
final class StoredRegularChoices: RegularChoicesMemory, @unchecked Sendable {
    static let shared = StoredRegularChoices()

    private let defaults: UserDefaults
    private let lock = NSLock()
    private static let dismissedKey = "regular.dismissed"
    private static let mutedKey = "regular.muted"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func read() -> RegularChoices {
        lock.withLock {
            RegularChoices(
                dismissed: Set(defaults.stringArray(forKey: Self.dismissedKey) ?? []),
                muted: Set(defaults.stringArray(forKey: Self.mutedKey) ?? [])
            )
        }
    }

    func dismiss(_ id: String) {
        lock.withLock {
            var dismissed = Set(defaults.stringArray(forKey: Self.dismissedKey) ?? [])
            dismissed.insert(id)
            defaults.set(dismissed.sorted(), forKey: Self.dismissedKey)
        }
    }

    func setReminds(_ id: String, _ reminds: Bool) {
        lock.withLock {
            var muted = Set(defaults.stringArray(forKey: Self.mutedKey) ?? [])
            if reminds { muted.remove(id) } else { muted.insert(id) }
            defaults.set(muted.sorted(), forKey: Self.mutedKey)
        }
    }
}

/// In memory: the tests, and a model made without the phone's.
final class KeptRegularChoices: RegularChoicesMemory, @unchecked Sendable {
    private let lock = NSLock()
    private var choices = RegularChoices()

    func read() -> RegularChoices { lock.withLock { choices } }
    func dismiss(_ id: String) { lock.withLock { _ = choices.dismissed.insert(id) } }
    func setReminds(_ id: String, _ reminds: Bool) {
        lock.withLock {
            if reminds { choices.muted.remove(id) } else { choices.muted.insert(id) }
        }
    }
}
