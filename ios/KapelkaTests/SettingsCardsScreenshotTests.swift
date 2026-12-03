import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// Screenshots of «Карты → счета» (#433): a long account name and the largest type, whole; the account's own screen;
/// the list away with the currency warning. 390 pt, light and dark. They run only when asked:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/433-shots ios/scripts/test.sh -only-testing:KapelkaTests/SettingsCardsScreenshotTests
@MainActor
@Suite("Снимки настроек: карты → счета", .enabled(if: screenshotsFolder != nil))
struct SettingsCardsScreenshotTests {
    private static let long = RecordAccount(
        id: "acc-long", name: "Зарплатная карта Kapitalbank для семейных расходов и поездок", currency: "UZS"
    )
    private static let dollars = RecordAccount(id: "acc-usd", name: "Доллары", currency: "USD")
    private static let tbc = RecordAccount(id: "acc-card", name: "Карта TBC", currency: "UZS")

    private static let cards = [
        CardAccount(card: "Humo", account: long.name, accountId: long.id, accountCurrency: "UZS", currency: .uzs),
        CardAccount(card: "Visa Kapitalbank", account: "Доллары", accountId: "acc-usd", accountCurrency: "USD", currency: .uzs),
    ]

    private static func form(_ answer: Result<[RecordAccount], RecordsFailure>) async -> CardAccountsForm {
        let form = CardAccountsForm(cards: cards) { answer }
        await form.load()
        return form
    }

    @Test("карты → счета: длинное имя и самый крупный шрифт; экран выбора счёта; без связи — предупреждение о валюте")
    func screens() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let loaded = await Self.form(.success([Self.tbc, Self.long, Self.dollars]))
        let offline = await Self.form(.failure(.later(.offline)))
        let screens: [(String, AnyView)] = [
            ("Cards", AnyView(Form { CardAccountsSection(form: loaded) }.navigationTitle("Настройки"))),
            ("CardsOffline", AnyView(Form { CardAccountsSection(form: offline) }.navigationTitle("Настройки"))),
            ("CardsPicker", AnyView(CardAccountPicker(form: loaded, card: "Humo", accounts: [Self.tbc, Self.long, Self.dollars]))),
        ]
        for (name, screen) in screens {
            for style in [UIUserInterfaceStyle.light, .dark] {
                let theme = style == .dark ? "Dark" : ""
                try await shot(screen, style: style, type: .large, height: 844, to: folder.appending(path: "\(name)\(theme).png"))
                try await shot(screen, style: style, type: .accessibility5, height: 2_400,
                               to: folder.appending(path: "\(name)\(theme)Largest.png"))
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
        let root = NavigationStack {
            screen
                .navigationBarTitleDisplayMode(.inline)
        }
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
