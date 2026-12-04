import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// Screenshots of the settings (#654): the sheet set up and not yet set up, and «Настройка телефона» — 390 pt, light
/// and dark, the usual type and the large. They run only when asked:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/654-shots ios/scripts/test.sh -only-testing:KapelkaTests/SettingsScreenshotTests
@MainActor
@Suite("Снимки настроек", .enabled(if: screenshotsFolder != nil), .serialized)
struct SettingsScreenshotTests {
    private static let service = "uz.kapelka.tests.654-settings-shots"
    private static let address = URL(string: "https://kapelka-pc.example-tailnet.ts.net")

    private static let actions = SettingsActions(
        checkConnection: { _, _ in "" }, journal: { [] }, save: {}, cancel: {}
    )

    private static func cards() async -> CardAccountsForm {
        let cards = [
            CardAccount(card: "Humo", account: "Карта", accountId: "acc-card", accountCurrency: "UZS", currency: .uzs),
            CardAccount(card: "Visa", account: "Доллары", accountId: "acc-usd", accountCurrency: "USD", currency: nil),
        ]
        let form = CardAccountsForm(cards: cards) {
            .success([
                RecordAccount(id: "acc-card", name: "Карта", currency: "UZS"),
                RecordAccount(id: "acc-usd", name: "Доллары", currency: "USD"),
            ])
        }
        await form.load()
        return form
    }

    @Test("настройки: повседневное сверху, без настройки — строка сверху с пометкой; «Настройка телефона»")
    func screens() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let signIn = SignInHarness(service: Self.service)
        signIn.clean()
        defer { signIn.clean() }
        let auth = AuthSession(client: signIn.client)
        let cards = await Self.cards()
        let signature = SignatureLine(text: "Подпись сборки — до 10\u{00A0}декабря, 5 дней", isUrgent: false)
        let account = AccountSection(auth: auth, hasCopy: false) {}

        let configured = SettingsDraft(address: Self.address?.absoluteString ?? "", hasToken: true)
        let fresh = SettingsDraft(address: "", hasToken: false)
        let checked = SettingsDraft(address: Self.address?.absoluteString ?? "", hasToken: true)
        checked.checkLine.finish(checked.checkLine.start(), with: "Сервер доступен, токен принят")

        let screens: [(String, AnyView)] = [
            ("654-Settings", AnyView(SettingsScreen(
                setup: .of(address: Self.address, hasToken: true), signature: signature, account: account,
                cards: cards, draft: configured, actions: Self.actions
            ))),
            ("654-SettingsNeedsSetup", AnyView(SettingsScreen(
                setup: .of(address: nil, hasToken: false), signature: nil, account: account,
                cards: CardAccountsForm(cards: []) { .success([]) }, draft: fresh, actions: Self.actions
            ))),
            ("654-PhoneSetup", AnyView(PhoneSetupView(draft: checked, actions: Self.actions))),
        ]
        for (name, screen) in screens {
            let tall: CGFloat = name == "654-PhoneSetup" ? 2_000 : 1_000
            for style in [UIUserInterfaceStyle.light, .dark] {
                let theme = style == .dark ? "Dark" : ""
                try await shot(screen, style: style, type: .large, height: tall,
                               to: folder.appending(path: "\(name)\(theme).png"))
                try await shot(screen, style: style, type: .accessibility3, height: min(tall * 2.6, 2_600),
                               to: folder.appending(path: "\(name)\(theme)Large.png"))
            }
        }
    }

    private func shot(
        _ screen: AnyView, style: UIUserInterfaceStyle, type: DynamicTypeSize, height: CGFloat, to file: URL
    ) async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: height)
        window.overrideUserInterfaceStyle = style
        let root = NavigationStack { screen }
            .tint(.primary)
            .environment(\.dynamicTypeSize, type)
        window.rootViewController = UIHostingController(rootView: root)
        window.isHidden = false
        try await Task.sleep(for: .milliseconds(800))
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        try #require(image.pngData()).write(to: file)
    }
}
