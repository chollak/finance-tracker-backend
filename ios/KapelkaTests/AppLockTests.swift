import Foundation
import SwiftUI
import Testing
@testable import Kapelka

/// «Вход по Face ID» и заглушка без сумм (#834): когда просить Face ID снова и когда закрывать экран.
@MainActor
@Suite("Вход по Face ID")
struct AppLockTests {
    private static func defaults() -> UserDefaults {
        let name = "AppLockTests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    @Test("правило: выключено — никогда; включено — с минуты в фоне")
    func rule() {
        let start = Date(timeIntervalSince1970: 1_000)
        #expect(!AppLockRule.shouldLock(enabled: false, backgroundedAt: start, now: start + 3_600))
        #expect(!AppLockRule.shouldLock(enabled: true, backgroundedAt: nil, now: start))
        #expect(!AppLockRule.shouldLock(enabled: true, backgroundedAt: start, now: start + 59))
        #expect(AppLockRule.shouldLock(enabled: true, backgroundedAt: start, now: start + 60))
    }

    @Test("заглушка: в фоне — всегда; неактивно — только с блокировкой; на экране — нет")
    func cover() {
        #expect(AppLockRule.covers(phase: .background, enabled: false))
        #expect(AppLockRule.covers(phase: .background, enabled: true))
        #expect(!AppLockRule.covers(phase: .inactive, enabled: false))
        #expect(AppLockRule.covers(phase: .inactive, enabled: true))
        #expect(!AppLockRule.covers(phase: .active, enabled: true))
    }

    @Test("по умолчанию выключено и не заперто; холодный старт с блокировкой — заперто")
    func coldStart() {
        let defaults = Self.defaults()
        #expect(!AppLock(defaults: defaults).isEnabled)
        #expect(!AppLock(defaults: defaults).isLocked)
        defaults.set(true, forKey: AppLock.enabledKey)
        #expect(AppLock(defaults: defaults).isLocked)
    }

    @Test("вернулся быстрее минуты — открыто; через минуту — заперто; заглушка сходит на экране")
    func returns() {
        var clock = Date(timeIntervalSince1970: 1_000)
        let defaults = Self.defaults()
        let lock = AppLock(defaults: defaults, now: { clock })
        lock.isEnabled = true
        #expect(defaults.bool(forKey: AppLock.enabledKey))

        lock.sceneChanged(.inactive)
        lock.sceneChanged(.background)
        #expect(lock.showsShield)
        clock += 30
        lock.sceneChanged(.active)
        #expect(!lock.isLocked)
        #expect(!lock.showsShield)

        lock.sceneChanged(.background)
        clock += 61
        lock.sceneChanged(.inactive)
        lock.sceneChanged(.active)
        #expect(lock.isLocked)
        #expect(lock.showsShield)

        lock.disable()
        #expect(!lock.isLocked)
        #expect(!lock.isEnabled)
    }
}
