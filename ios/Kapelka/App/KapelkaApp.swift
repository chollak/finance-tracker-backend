import SwiftUI
import UserNotifications

/// The app itself; `KapelkaMain` starts it unless the tests run.
struct KapelkaApp: App {
    private let services: AppServices
    @State private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase

    init() {
        let services = AppServices.shared
        self.services = services
        _model = State(initialValue: AppModel(services: services))
        services.autoSender.start()
        // Before the launch ends: a tap on a notification that launched the app comes to it (FT-253)
        UNUserNotificationCenter.current().delegate = NoticePresenter.shared
        // Crashes and hangs of earlier runs come with a later launch (#747); kept for the process
        if let client = services.crashReports {
            Self.crashDiagnostics = CrashDiagnostics(client: client)
            Self.crashDiagnostics?.start()
        }
    }

    @MainActor private static var crashDiagnostics: CrashDiagnostics?

    var body: some Scene {
        WindowGroup {
            // Notifications are asked from Home's «Включить уведомления» after the first record (#939), not here
            RootView(model: model)
                // The UI tests' tour in the dark theme (#948); `nil` — the system's, always outside the demo
                .preferredColorScheme(UITestingDemo.colorScheme)
        }
        // On screen a haptic answers, off it a notification (FT-251): the phase from the start, before any change
        .onChange(of: scenePhase, initial: true) { _, phase in
            services.feedback.screenChanged(isActive: phase == .active)
            // The cover without money and «Вход по Face ID» (#834)
            AppLock.shared.sceneChanged(phase)
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active: Task { await model.appBecameActive() }
            case .background: Task { await model.appMovedToBackground() }
            default: break
            }
        }
        .backgroundTask(.appRefresh(BackgroundSend.taskIdentifier)) { [background = services.background] in
            await background.run()
        }
    }
}
