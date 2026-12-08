import Foundation
import Testing
@testable import Kapelka

/// The app's own Info.plist: the tests run inside the app, so `Bundle.main` is Kapelka.app.
@Suite("Сборка приложения")
struct AppBundleTests {
    @Test("фоновая отправка разрешена: id задачи и режим fetch")
    func backgroundRefreshRegistered() {
        let info = Bundle.main.infoDictionary ?? [:]
        let identifiers = info["BGTaskSchedulerPermittedIdentifiers"] as? [String] ?? []
        let modes = info["UIBackgroundModes"] as? [String] ?? []

        #expect(identifiers == [BackgroundSend.taskIdentifier])
        #expect(modes.contains("fetch"))
    }

    @Test("в Info.plist нет токена и ничего похожего")
    func noSecretsInInfoPlist() {
        let keys = (Bundle.main.infoDictionary ?? [:]).keys
        #expect(!keys.contains { $0.localizedCaseInsensitiveContains("token") })
    }

    @Test("у приложения есть иконка — знак Kapelka из Assets.xcassets (FT-169)")
    func appIconInBundle() {
        let icons = Bundle.main.infoDictionary?["CFBundleIcons"] as? [String: Any]
        let primary = icons?["CFBundlePrimaryIcon"] as? [String: Any]

        #expect(primary?["CFBundleIconName"] as? String == "AppIcon")
        #expect(Bundle.main.url(forResource: "Assets", withExtension: "car") != nil)
    }

    @Test("микрофон и распознавание объясняют, зачем: без этого iOS не покажет вопрос")
    func voicePermissionTexts() {
        let info = Bundle.main.infoDictionary ?? [:]
        #expect((info["NSMicrophoneUsageDescription"] as? String)?.isEmpty == false)
        #expect((info["NSSpeechRecognitionUsageDescription"] as? String)?.isEmpty == false)
    }

    @Test("«Записать трату» и «Отправить очередь» лежат в сборке — iOS покажет их сразу после установки")
    func appShortcutsInBundle() throws {
        let metadata = try #require(Bundle.main.url(forResource: "Metadata", withExtension: "appintents"))
        let files = FileManager.default.enumerator(at: metadata, includingPropertiesForKeys: [.isRegularFileKey])?
            .compactMap { $0 as? URL }
            .filter { (try? $0.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true } ?? []
        let text = try files.map { String(decoding: try Data(contentsOf: $0), as: UTF8.self) }.joined()

        #expect(text.contains("RecordExpenseIntent"))
        #expect(text.contains("SendQueueIntent"))
        #expect(text.contains("Записать трату"))
        #expect(text.contains("Отправить очередь"))
        #expect(text.contains("RecordPaymentIntent"))
        #expect(text.contains("Записать оплату"))
        #expect(text.contains("AskAfterBankIntent"))
        #expect(text.contains("Спросить про перевод"))
    }

    @Test("«Записать трату» открывает приложение, «Отправить очередь» и «Записать оплату» — нет")
    func intentsOpenApp() {
        #expect(RecordExpenseIntent.openAppWhenRun)
        #expect(SendQueueIntent.openAppWhenRun == false)
        #expect(RecordPaymentIntent.openAppWhenRun == false)
        #expect(AskAfterBankIntent.openAppWhenRun == false)
    }

    @Test("под тестами приложение только хозяин: очередь и сеть не запускаются")
    func testHostStartsNothing() {
        #expect(TestRun.isActive)
    }
}
