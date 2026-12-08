import Observation
import SwiftUI

/// The tabs, the capture sheet over them and the settings sheet (FT-220, «Главная» — #482, the capture sheet — #655).
/// Recording is not a tab (HIG: tabs navigate, an action is not one): the field «Записать…» over the tab bar opens the
/// sheet from any tab, as the mini-player of Music does.
@MainActor
@Observable
final class AppNavigation {
    enum Tab: Hashable {
        /// «Главная»: balances and the month from the copy on the phone (#482).
        case home
        /// «Записи»: the server's records by day.
        case records
        /// «Аналитика»: where the money went, from the copy on the phone (#656).
        case analytics
    }

    /// How the capture sheet opens: what the person reached for decides what is ready when it shows.
    enum CaptureStart: Equatable {
        /// A tap on the field «Записать…»: the keyboard, the sheet expanded.
        case keyboard
        /// The microphone, the Action Button: listening already, half the screen — the words show at its top.
        case voice
        /// A notification about a phrase: the card and the queue, no keyboard.
        case look
    }

    var tab: Tab = .home
    var showsSettings = false
    /// What Home's tiles asked of «Аналитика» (#656): a kind, the current month.
    private(set) var analyticsRequest: AnalyticsRequest?
    /// The capture sheet is up; `captureStart` says how it opened.
    var showsCapture = false
    private(set) var captureStart: CaptureStart = .look
    /// The detent the sheet shows at: `.large` with the keyboard, `.medium` otherwise; the person may drag it.
    var captureDetent: PresentationDetent = .medium

    /// The settings asked for from the capture sheet: they open once it is down — a sheet does not open over a sheet.
    private var settingsAfterCapture = false
    /// The capture sheet asked for while the settings are up: it opens once they close.
    private var captureAfterSettings: CaptureStart?
    /// The weekly reminder's tap (#897), until the root opens «Сверка по выписке».
    private var statementAsked = false

    private let listenRequest: ListenRequest
    private let openRequest: OpenRequest

    init(listenRequest: ListenRequest = .shared, openRequest: OpenRequest = .shared) {
        self.listenRequest = listenRequest
        self.openRequest = openRequest
    }

    /// A tap on a notification (FT-253): its place — the capture sheet, «Записи», the settings. Over unsaved settings
    /// nothing opens until they close: they may hold an address or a token not saved yet. Returns the record «Записи»
    /// should scroll to (FT-254), if the tap names one.
    @discardableResult
    func takeOpenRequest() -> String? {
        guard let target = openRequest.take() else { return nil }
        switch target.place {
        case .capture:
            openCapture(.look)
        case .records:
            tab = .records
            // The record is on «Записи»: the sheet over them would hide it
            showsCapture = false
        case .settings:
            openSettings()
        case .statement:
            // «Сверка по выписке» is a cover over the tabs, opened by the root (`takeStatementRequest`)
            showsCapture = false
            statementAsked = true
        }
        return target.place == .records ? target.record : nil
    }

    /// A tap on the weekly reminder asked for «Сверка по выписке» (#897): `true` once per tap.
    func takeStatementRequest() -> Bool {
        guard statementAsked else { return false }
        statementAsked = false
        return true
    }

    /// Observed by the screen: a tap on a notification while the app is open or opening.
    var openPending: OpenTarget? { openRequest.target }

    /// A tap on a record of the card on the capture sheet (FT-252): the same way as a notification's, so «Записи»
    /// refresh, scroll to it and light it (FT-254).
    func open(_ target: OpenTarget) {
        openRequest.ask(target)
    }

    /// The field «Записать…», its microphone, the queue's line on Home. While the settings are up it waits for them.
    func openCapture(_ start: CaptureStart) {
        guard !showsSettings else {
            captureAfterSettings = start
            return
        }
        captureStart = start
        captureDetent = start == .keyboard ? .large : .medium
        showsCapture = true
    }

    /// A tile of Home (#656): «Аналитика» on the current month of its kind.
    func openAnalytics(_ kind: Record.Kind) {
        analyticsRequest = AnalyticsRequest(kind: kind)
        tab = .analytics
    }

    /// The gear: over the capture sheet it waits for the sheet to go down (`captureDismissed`).
    func openSettings() {
        guard showsCapture else {
            showsSettings = true
            return
        }
        settingsAfterCapture = true
        showsCapture = false
    }

    /// The capture sheet is down: the settings asked for from it open now.
    func captureDismissed() {
        guard settingsAfterCapture else { return }
        settingsAfterCapture = false
        showsSettings = true
    }

    /// The settings are down: the capture sheet asked for meanwhile opens now. `true` — it did.
    @discardableResult
    func settingsDismissed() -> Bool {
        guard !showsSettings, let start = captureAfterSettings else { return false }
        captureAfterSettings = nil
        openCapture(start)
        return true
    }

    /// «Записать трату» from the Action Button: `true` once per press when the microphone should start now — with the
    /// capture sheet up, whichever tab is open. It waits while the app is not active (the microphone does not start in
    /// the background) or the settings are open: they may hold an address or a token not saved yet.
    func takeListenRequest(sceneActive: Bool) -> Bool {
        guard sceneActive, !showsSettings, listenRequest.take() else { return false }
        if !showsCapture {
            openCapture(.voice)
        }
        return true
    }

    /// The journal's runs of the presses just taken (#241).
    func takeListenRuns() -> [UUID] {
        listenRequest.takeRuns()
    }

    /// Observed by the screen: a press of the Action Button while the app is open.
    var listenPending: Bool { listenRequest.isPending }

    /// «Записи» is seen: it refreshes on opening, on coming back to the app and when the settings close — the
    /// address or the token may be new. Only the background takes it off screen: the notification shade, Control
    /// Center or the app switcher over the app make it `.inactive`, and the list under them must not refresh — two
    /// requests and the scrolled pages gone each time. The microphone still waits for `.active`. The capture sheet
    /// leaves «Записи» under it in sight.
    func recordsOnScreen(scenePhase: ScenePhase) -> Bool {
        scenePhase != .background && tab == .records && !showsSettings
    }

    /// The first launch opens the settings; «Записать трату» before the address is set listens first, and the queue
    /// keeps the phrase until the settings are in. The app opens on «Главная», as the Mini App does (#482); without the
    /// sign-in Home asks for it, and the field over the tabs records with the token alone.
    func appeared(isConfigured: Bool, isSignedIn: Bool = false) {
        guard !listenRequest.isPending else { return }
        if !isConfigured {
            showsSettings = true
        }
    }
}
