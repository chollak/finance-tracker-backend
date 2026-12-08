import SwiftUI
import UIKit

/// The window over everything (#834): the cover without money in the background and the lock until Face ID. A window
/// of its own, over the alerts' level — a SwiftUI overlay on the tabs would leave the sheets (a record's card, the
/// settings) uncovered.
@MainActor
final class PrivacyShield {
    static let shared = PrivacyShield()

    private var window: UIWindow?

    /// Once the scene is there; again does nothing.
    func install(lock: AppLock) {
        guard window == nil,
              let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first
        else { return }
        let window = PassThroughWindow(windowScene: scene)
        window.blocks = { [lock] in lock.showsShield }
        window.windowLevel = .alert + 1
        let host = UIHostingController(rootView: PrivacyShieldView(lock: lock))
        host.view.backgroundColor = .clear
        window.rootViewController = host
        window.isHidden = false
        self.window = window
    }
}

/// Lets every touch through while the shield draws nothing; with the cover or the lock up it takes them all, so
/// nothing under it is pressed.
private final class PassThroughWindow: UIWindow {
    var blocks: @MainActor () -> Bool = { false }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        blocks() ? super.hitTest(point, with: event) : nil
    }
}

/// The cover and the lock: Pastel's background, the name, and on the lock «Открыть» — Face ID asked at once, the button
/// asks again after a cancel.
struct PrivacyShieldView: View {
    let lock: AppLock

    var body: some View {
        ZStack {
            if lock.showsShield {
                PrivacyCover(locked: lock.isLocked, unlocking: lock.isUnlocking) {
                    Task { await lock.unlock() }
                }
                .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.2), value: lock.showsShield)
        // Locked and on screen: Face ID at once, no tap first — once per lock
        .task(id: lock.isLocked && !lock.isCovered) {
            if lock.isLocked && !lock.isCovered { await lock.unlockOnAppear() }
        }
    }
}

/// What the shield draws: no money, no records — the app's name and, locked, the way in.
struct PrivacyCover: View {
    let locked: Bool
    var unlocking = false
    var unlock: () -> Void = {}

    var body: some View {
        VStack(spacing: 16) {
            Spacer()
            Image(systemName: locked ? "lock.fill" : "drop.fill")
                .font(.system(size: 44, weight: .semibold))
                .foregroundStyle(PastelColor.ink.color)
                .accessibilityHidden(true)
            Text("Kapelka")
                .font(.title.weight(.heavy))
                .foregroundStyle(PastelColor.ink.color)
            if locked {
                Text("Записи и остатки скрыты")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
            }
            Spacer()
            if locked {
                Button("Открыть", action: unlock)
                    .buttonStyle(.pastelPrimary)
                    .disabled(unlocking)
                    .padding(.horizontal, 24)
                    .padding(.bottom, 24)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(PastelColor.background.color.ignoresSafeArea())
        .accessibilityElement(children: .contain)
    }
}

/// «Вход по Face ID» in the settings (#834): saved at once, like a system setting. Turning it on asks Face ID once, so
/// one who cannot pass it does not lock themselves out.
struct AppLockSection: View {
    let lock: AppLock
    @State private var problem: String?

    var body: some View {
        Section {
            Toggle("Вход по \(AppLock.methodName)", isOn: Binding(
                get: { lock.isEnabled },
                set: { on in on ? turnOn() : lock.disable() }
            ))
        } footer: {
            Text(problem ?? "Kapelka попросит \(AppLock.methodName) после минуты в фоне. Запись трат командами, "
                + "виджетом и Apple Pay работает и без него.")
        }
    }

    private func turnOn() {
        guard AppLock.canCheckOwner else {
            problem = "Сначала задайте код-пароль в настройках iPhone."
            return
        }
        problem = nil
        lock.isEnabled = true
    }
}
