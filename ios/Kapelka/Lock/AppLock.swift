import Foundation
import LocalAuthentication
import Observation
import SwiftUI

/// When the app asks for Face ID again (#834): with «Вход по Face ID» on, after a minute and more in the background.
/// A quick look at another app and back opens straight away. A pure rule, the tests hold it.
enum AppLockRule {
    /// In the background this long and more — locked again.
    static let timeout: TimeInterval = 60

    static func shouldLock(enabled: Bool, backgroundedAt: Date?, now: Date, timeout: TimeInterval = timeout) -> Bool {
        guard enabled, let backgroundedAt else { return false }
        return now.timeIntervalSince(backgroundedAt) >= timeout
    }

    /// The cover over the screen (#834): always in the background — the app switcher's picture is taken there and shows
    /// no money; while only inactive (Control Center, the Face ID prompt, a system alert) — only with the lock on, so a
    /// permission alert does not hide what it asks about for everyone.
    static func covers(phase: ScenePhase, enabled: Bool) -> Bool {
        switch phase {
        case .background: true
        case .inactive: enabled
        default: false
        }
    }
}

/// «Вход по Face ID» (#834): off by default; on — a cold start and a return after `AppLockRule.timeout` open locked
/// until Face ID, Touch ID or the phone's passcode (`.deviceOwnerAuthentication`, the system's own fallback — no
/// password of ours). Only the screen is locked: the queue, Apple Pay payments, the widget and the commands of the
/// Action Button write as before.
@MainActor
@Observable
final class AppLock {
    static let shared = AppLock()
    static let enabledKey = "appLockEnabled"

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let now: () -> Date
    @ObservationIgnored private var backgroundedAt: Date?
    /// Face ID was asked by itself since the lock came: after a cancel only the button asks again.
    @ObservationIgnored private var askedSinceLock = false

    var isEnabled: Bool {
        didSet { defaults.set(isEnabled, forKey: Self.enabledKey) }
    }

    private(set) var isLocked: Bool
    private(set) var isCovered = false
    private(set) var isUnlocking = false

    init(defaults: UserDefaults = .standard, now: @escaping () -> Date = Date.init) {
        self.defaults = defaults
        self.now = now
        let enabled = defaults.bool(forKey: Self.enabledKey)
        isEnabled = enabled
        // A cold start with the lock on opens locked
        isLocked = enabled
    }

    /// What the shield shows: the lock, the cover, or nothing.
    var showsShield: Bool { isLocked || isCovered }

    func sceneChanged(_ phase: ScenePhase) {
        isCovered = AppLockRule.covers(phase: phase, enabled: isEnabled)
        switch phase {
        case .background:
            if backgroundedAt == nil { backgroundedAt = now() }
        case .active:
            if AppLockRule.shouldLock(enabled: isEnabled, backgroundedAt: backgroundedAt, now: now()) {
                isLocked = true
                askedSinceLock = false
            }
            backgroundedAt = nil
        default:
            break
        }
    }

    /// Turned off in the settings: nothing to unlock any more.
    func disable() {
        isEnabled = false
        isLocked = false
    }

    /// The lock on screen asks by itself, once: a cancelled prompt does not come back on its own (#834).
    func unlockOnAppear() async {
        guard isLocked, !askedSinceLock else { return }
        askedSinceLock = true
        await unlock()
    }

    /// Face ID, Touch ID or the passcode. A phone with no passcode at all has nothing to check against: it opens.
    func unlock() async {
        guard isLocked, !isUnlocking else { return }
        isUnlocking = true
        defer { isUnlocking = false }
        let context = LAContext()
        var problem: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &problem) else {
            isLocked = false
            return
        }
        if (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Открыть Kapelka")) == true {
            isLocked = false
        }
    }

    /// The word for the settings' row: «Face ID», «Touch ID», «Optic ID» or «код-пароль».
    static var methodName: String {
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        switch context.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        case .opticID: return "Optic ID"
        default: return "код-пароль"
        }
    }

    /// The phone can check its owner at all: a passcode is set.
    static var canCheckOwner: Bool {
        LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
    }
}
