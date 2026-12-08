import SwiftUI
import Testing
import UserNotifications
@testable import Kapelka

/// Two tabs and the capture sheet over them (FT-220, #655): «Записать трату» from the Action Button always opens the
/// sheet and listens, whichever tab the app was on; «Записи» counts as on screen only while its tab is open in the
/// active app.
@MainActor
@Suite("Вкладки и лист записи")
struct AppNavigationTests {
    private let request = ListenRequest()

    @Test("«Записать трату» с вкладки «Записи» — открывает лист записи и слушает, один раз; вкладка та же")
    func listenFromRecords() {
        let navigation = AppNavigation(listenRequest: request)
        navigation.tab = .records
        request.ask()

        #expect(navigation.takeListenRequest(sceneActive: true))
        #expect(navigation.showsCapture)
        #expect(navigation.captureStart == .voice)
        #expect(navigation.captureDetent == .medium)
        #expect(navigation.tab == .records)
        #expect(request.isPending == false)
        #expect(navigation.takeListenRequest(sceneActive: true) == false)
    }

    @Test("с листом записи на экране — слушает там же, лист не открывается заново")
    func listenWithSheetUp() {
        let navigation = AppNavigation(listenRequest: request)
        navigation.openCapture(.keyboard)
        request.ask()

        #expect(navigation.takeListenRequest(sceneActive: true))
        #expect(navigation.showsCapture)
        // Opened from the field: the press does not shrink it
        #expect(navigation.captureStart == .keyboard)
        #expect(navigation.captureDetent == .large)
    }

    @Test("вкладки — только «Главная» и «Записи»: записи нет среди них")
    func tabs() {
        let navigation = AppNavigation(listenRequest: request)
        #expect(navigation.tab == .home)
        navigation.tab = .records
        #expect(navigation.tab == .records)
    }

    @Test("поле «Записать…» открывает лист с клавиатурой во весь экран, микрофон — на половину")
    func openFromField() {
        let navigation = AppNavigation(listenRequest: request)
        navigation.openCapture(.keyboard)
        #expect(navigation.showsCapture)
        #expect(navigation.captureStart == .keyboard)
        #expect(navigation.captureDetent == .large)

        navigation.showsCapture = false
        navigation.openCapture(.voice)
        #expect(navigation.captureStart == .voice)
        #expect(navigation.captureDetent == .medium)
    }

    @Test("пока открыты настройки или приложение не на экране — просьба ждёт")
    func waitsForScreen() {
        let navigation = AppNavigation(listenRequest: request)
        navigation.tab = .records
        request.ask()

        navigation.showsSettings = true
        #expect(navigation.takeListenRequest(sceneActive: true) == false)
        navigation.showsSettings = false
        #expect(navigation.takeListenRequest(sceneActive: false) == false)
        #expect(request.isPending)
        #expect(navigation.showsCapture == false)

        #expect(navigation.takeListenRequest(sceneActive: true))
        #expect(navigation.showsCapture)
        #expect(navigation.tab == .records)
    }

    @Test("без просьбы ничего не меняется")
    func noRequest() {
        let navigation = AppNavigation(listenRequest: request)
        navigation.tab = .records
        #expect(navigation.takeListenRequest(sceneActive: true) == false)
        #expect(navigation.tab == .records)
        #expect(navigation.showsCapture == false)
    }

    @Test("настройки из листа записи — после того как лист ушёл: лист из листа не открывается")
    func settingsFromSheet() {
        let navigation = AppNavigation(listenRequest: request)
        navigation.openCapture(.keyboard)

        navigation.openSettings()
        #expect(navigation.showsCapture == false)
        #expect(navigation.showsSettings == false)

        navigation.captureDismissed()
        #expect(navigation.showsSettings)
        // Once: closing the capture sheet another time opens nothing
        navigation.showsSettings = false
        navigation.captureDismissed()
        #expect(navigation.showsSettings == false)

        // Without the sheet the gear opens them at once
        navigation.openSettings()
        #expect(navigation.showsSettings)
    }

    @Test("лист записи, попрошенный поверх настроек, открывается, когда они закрылись")
    func captureAfterSettings() {
        let navigation = AppNavigation(listenRequest: request)
        navigation.showsSettings = true

        navigation.openCapture(.look)
        #expect(navigation.showsCapture == false)

        navigation.showsSettings = false
        #expect(navigation.settingsDismissed())
        #expect(navigation.showsCapture)
        #expect(navigation.captureStart == .look)
        #expect(navigation.settingsDismissed() == false)
    }

    @Test("«Записи» на экране — своя вкладка, приложение не в фоне, шторки настроек поверх нет")
    func recordsOnScreen() {
        let navigation = AppNavigation(listenRequest: request)
        #expect(navigation.recordsOnScreen(scenePhase: .active) == false)
        navigation.tab = .records
        #expect(navigation.recordsOnScreen(scenePhase: .active))
        // Пункт управления, шторка уведомлений, переключатель приложений: список под ними на экране
        #expect(navigation.recordsOnScreen(scenePhase: .inactive))
        #expect(navigation.recordsOnScreen(scenePhase: .background) == false)
        // The capture sheet leaves the list in sight under it
        navigation.openCapture(.voice)
        #expect(navigation.recordsOnScreen(scenePhase: .active))
        // Closing the settings refreshes: the address or the token may be new
        navigation.showsCapture = false
        navigation.showsSettings = true
        #expect(navigation.recordsOnScreen(scenePhase: .active) == false)
    }

    @Test("обновляет только возврат из фона, а не шторка или Пункт управления поверх приложения")
    func refreshOnlyAfterBackground() throws {
        let harness = try OfflineHarness()
        let navigation = AppNavigation(listenRequest: request)
        navigation.tab = .records
        let list = harness.makeList()
        let refreshes = { (phases: [ScenePhase]) in
            phases.filter { list.setOnScreen(navigation.recordsOnScreen(scenePhase: $0)) }.count
        }

        // Opened the tab, then the shade and Control Center came and went
        #expect(refreshes([.active, .inactive, .active, .inactive, .active]) == 1)
        // Home, then back to the app
        #expect(refreshes([.inactive, .background, .inactive, .active]) == 1)
    }

    // MARK: A tap on a notification (FT-253)

    @Test("нажатие на уведомление: «Записи», лист записи или настройки — один раз")
    func openFromNotice() {
        let open = OpenRequest()
        let navigation = AppNavigation(listenRequest: request, openRequest: open)

        open.ask(OpenTarget(.records))
        #expect(navigation.openPending == OpenTarget(.records))
        #expect(navigation.takeOpenRequest() == nil)
        #expect(navigation.tab == .records)
        #expect(navigation.openPending == nil)

        // A notice about a phrase opens the capture sheet over the tab that was open, without the keyboard
        open.ask(OpenTarget(.capture))
        navigation.takeOpenRequest()
        #expect(navigation.showsCapture)
        #expect(navigation.captureStart == .look)
        #expect(navigation.tab == .records)

        // The settings wait for the sheet to go down
        open.ask(OpenTarget(.settings))
        navigation.takeOpenRequest()
        #expect(navigation.showsCapture == false)
        navigation.captureDismissed()
        #expect(navigation.showsSettings)

        // Taken once: nothing changes without a new tap
        navigation.showsSettings = false
        navigation.takeOpenRequest()
        #expect(navigation.showsSettings == false)
    }

    @Test("напоминание о сверке открывает «Сверку по выписке» один раз и убирает лист записи")
    func openStatementFromReminder() {
        let open = OpenRequest()
        let navigation = AppNavigation(listenRequest: request, openRequest: open)
        navigation.openCapture(.keyboard)
        #expect(navigation.takeStatementRequest() == false)

        open.ask(OpenTarget(.statement))
        #expect(navigation.takeOpenRequest() == nil)
        #expect(navigation.showsCapture == false)
        #expect(navigation.takeStatementRequest())
        #expect(navigation.takeStatementRequest() == false)
    }

    @Test("место «Сверка по выписке» доходит через userInfo уведомления")
    func statementPlaceTravels() {
        #expect(OpenTarget(userInfo: AppPlace.statement.userInfo) == OpenTarget(.statement))
    }

    @Test("последнее нажатие важнее прежнего, пока экран его не взял")
    func lastTapWins() {
        let open = OpenRequest()
        let navigation = AppNavigation(listenRequest: request, openRequest: open)

        open.ask(OpenTarget(.settings))
        open.ask(OpenTarget(.records))
        navigation.takeOpenRequest()

        #expect(navigation.tab == .records)
        #expect(navigation.showsSettings == false)
    }

    @Test("уведомление несёт, куда открыть; чужое или старое (FT-179, без места) — никуда")
    func placeOfNotice() {
        #expect(AppPlace(userInfo: [AppPlace.userInfoKey: "records"]) == .records)
        #expect(AppPlace(userInfo: [AppPlace.userInfoKey: "capture"]) == .capture)
        #expect(AppPlace(userInfo: [AppPlace.userInfoKey: "settings"]) == .settings)
        #expect(AppPlace(userInfo: [:]) == nil)
        #expect(AppPlace(userInfo: [AppPlace.userInfoKey: "shop"]) == nil)
        #expect(AppPlace(userInfo: [AppPlace.userInfoKey: 1]) == nil)
        #expect(AppPlace.records.userInfo[AppPlace.userInfoKey] as? String == "records")
    }

    @Test("нажатие на «Записал: …» — «Записи» и запись, к которой перейти (FT-254); у других мест записи нет")
    func openRecord() {
        let open = OpenRequest()
        let navigation = AppNavigation(listenRequest: request, openRequest: open)

        open.ask(OpenTarget(.records, record: "rec-1"))
        #expect(navigation.openPending == OpenTarget(.records, record: "rec-1"))
        #expect(navigation.takeOpenRequest() == "rec-1")
        #expect(navigation.tab == .records)
        #expect(navigation.takeOpenRequest() == nil)

        open.ask(OpenTarget(.capture, record: "rec-2"))
        #expect(navigation.takeOpenRequest() == nil)
        #expect(navigation.showsCapture)
    }

    @Test("нажатие на запись карточки листа — тот же запрос: «Записи» и эта запись, лист уходит (FT-252)")
    func cardOpensItsRecord() throws {
        let open = OpenRequest()
        let navigation = AppNavigation(listenRequest: request, openRequest: open)
        navigation.openCapture(.voice)
        var capture = Capture(clientId: UUID(), text: "кофе 45", capturedAt: Date(), timeZoneIdentifier: "Asia/Tashkent")
        capture.state = .sent
        capture.attempts = 1
        capture.reply = try CaptureReplyBodies.reply(CaptureReplyBodies.coffee)
        var state = QueueState()
        state.captures = [capture]
        let card = LastPhrase.of(state, LastPhrase.Context(configured: true, now: Date(), calendar: .current))
        let target = try #require(card?.lines.first?.opens)

        navigation.open(target)

        #expect(navigation.openPending == OpenTarget(.records, record: CaptureReplyBodies.coffeeId))
        #expect(navigation.takeOpenRequest() == CaptureReplyBodies.coffeeId)
        #expect(navigation.tab == .records)
        #expect(navigation.showsCapture == false)
    }

    @Test("запись едет в userInfo уведомления рядом с местом; без неё и у старых — только место")
    func recordInUserInfo() {
        let notice = Notice(id: "wrote-x", body: "Записал: кофе", opens: .records, record: "rec-1")
        #expect(notice.userInfo[AppPlace.userInfoKey] as? String == "records")
        #expect(notice.userInfo[OpenTarget.recordKey] as? String == "rec-1")
        #expect(OpenTarget(userInfo: notice.userInfo) == OpenTarget(.records, record: "rec-1"))

        let plain = Notice(id: "kapelka.token", body: "…", opens: .settings)
        #expect(plain.userInfo[OpenTarget.recordKey] == nil)
        #expect(OpenTarget(userInfo: plain.userInfo) == OpenTarget(.settings))
        #expect(OpenTarget(userInfo: [AppPlace.userInfoKey: "records"]) == OpenTarget(.records))
        #expect(OpenTarget(userInfo: [AppPlace.userInfoKey: "records", OpenTarget.recordKey: 7]) == OpenTarget(.records))
        #expect(OpenTarget(userInfo: [:]) == nil)
    }

    @Test("открытое приложение уведомлений не показывает; шторка, Wallet, фон — баннер и список")
    func presentation() {
        #expect(NoticePresenter.presentation(onScreen: true) == [])
        #expect(NoticePresenter.presentation(onScreen: false) == [.banner, .list])
    }

    @Test("первый запуск без адреса открывает настройки — если не просили слушать")
    func firstLaunch() {
        let unset = AppNavigation(listenRequest: request)
        unset.appeared(isConfigured: false)
        #expect(unset.showsSettings)

        let configured = AppNavigation(listenRequest: ListenRequest())
        configured.appeared(isConfigured: true)
        #expect(configured.showsSettings == false)

        // «Записать трату» before the address is set: listen first, the queue keeps the phrase
        let asked = ListenRequest()
        asked.ask()
        let listening = AppNavigation(listenRequest: asked)
        listening.appeared(isConfigured: false)
        #expect(listening.showsSettings == false)
    }

    @Test("приложение открывается на «Главной», со входом и без (#482, #655)")
    func opensHome() {
        let signedIn = AppNavigation(listenRequest: ListenRequest())
        signedIn.appeared(isConfigured: true, isSignedIn: true)
        #expect(signedIn.tab == .home)

        let signedOut = AppNavigation(listenRequest: ListenRequest())
        signedOut.appeared(isConfigured: true, isSignedIn: false)
        #expect(signedOut.tab == .home)
        #expect(signedOut.showsCapture == false)
    }
}
