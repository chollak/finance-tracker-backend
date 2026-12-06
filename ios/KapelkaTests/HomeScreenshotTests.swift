import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// Screenshots of «Главная» to hold against the boards of the Mini App (#482): «Главная», «Главная · тёмная», «без
/// связи», «после первого запуска» — 390 pt, light and dark, the usual type and the large; the field «Записать…» over
/// the tab bar (#655). They run only when asked:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/482-shots ios/scripts/test.sh -only-testing:KapelkaTests/HomeScreenshotTests
@MainActor
@Suite("Снимки главной", .enabled(if: screenshotsFolder != nil))
struct HomeScreenshotTests {
    static let folder = screenshotsFolder

    /// 2026-10-20 12:00 in Tashkent: October, as on the boards.
    private static let now = Date(timeIntervalSince1970: 1_792_479_600)

    private static func account(_ id: String, _ name: String, currency: String = "UZS", opening: Int, order: Int) -> CopyAccount {
        CopyAccount(
            id: id, name: name, kind: id == "cash" ? "cash" : "card", currency: currency, openingBalanceMinor: opening,
            openingDate: "2026-10-01", openingAt: nil, isHidden: false, sortOrder: order, seq: 1
        )
    }

    private static func record(
        _ id: String, _ amount: Int, _ category: String, note: String, date: String, type: Record.Kind = .expense,
        time: String = "09:00:00", needsReview: Bool = false, source: String = "telegram"
    ) -> CopyRecord {
        CopyRecord(
            id: id, amountMinor: amount, type: type, semanticType: type.rawValue, needsReview: needsReview,
            description: note, date: date, merchant: nil, categoryId: category, accountId: "card", currency: "UZS",
            source: source,
            clientId: nil, isArchived: false, createdAt: "\(date)T\(time).000Z", updatedAt: nil, deletedAt: nil, seq: 1
        )
    }

    private static func category(_ id: String, _ name: String, _ color: String, type: Record.Kind = .expense) -> CopyCategory {
        CopyCategory(id: id, type: type, name: name, color: color, isHidden: false, isOther: false, sortOrder: 0,
                     presetKey: nil, seq: 1)
    }

    private static func input(fresh: Bool = false, queued: Int = 0, review: Bool = false) -> HomeInput {
        var input = HomeInput()
        input.accounts = [
            account("card", "Карта", opening: fresh ? 612_000_000 : 0, order: 0),
            account("cash", "Наличные", opening: 240_000_000, order: 1),
            account("usd", "Доллары", currency: "USD", opening: 9_500, order: 2),
        ]
        input.usdRate = .object(["effective": .object(["rateMinor": .number(1_285_000)])])
        input.settings = .object(["defaultAccountId": .string("card")])
        input.categories = [
            category("food", "Продукты", "peach"), category("taxi", "Транспорт", "sky"),
            category("cafe", "Кафе", "rose"), category("salary", "Зарплата", "mint", type: .income),
            category("home", "Дом", "sand"),
        ]
        input.queued = queued
        guard !fresh else { return input }
        input.records = [
            record("r1", 18_640_000, "food", note: "Супермаркет", date: "2026-10-20", time: "08:00:00",
                   source: review ? HomeReview.applePay : "telegram"),
            record("r2", 2_400_000, "taxi", note: "Такси", date: "2026-10-20", time: "06:00:00", needsReview: review),
            record("r3", 2_500_000, "cafe", note: "Кофе с собой", date: "2026-10-19",
                   source: review ? HomeReview.applePay : "telegram"),
            record("r4", 1_629_500_000, "salary", note: "Аванс", date: "2026-10-10", type: .income),
            record("r5", 747_400_000, "home", note: "Аренда", date: "2026-10-05"),
        ]
        return input
    }

    @Test("главная, светлая и тёмная, обычный и крупный шрифт; без связи; после первого запуска")
    func screens() async throws {
        let folder = try #require(Self.folder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let variants: [(String, HomeInput)] = [
            ("Home", Self.input()),
            ("HomeQueued", Self.input(queued: 2)),
            ("HomeFresh", Self.input(fresh: true)),
            ("HomeReview", Self.input(queued: 1, review: true)),
        ]
        for (name, input) in variants {
            let summary = HomeSummary.make(input, now: Self.now)
            for style in [UIUserInterfaceStyle.light, .dark] {
                let theme = style == .dark ? "Dark" : ""
                try await shot(summary, style: style, type: .large, height: 844, to: folder.appending(path: "\(name)\(theme).png"))
                try await shot(summary, style: style, type: .accessibility2, height: 1_900,
                               to: folder.appending(path: "\(name)\(theme)Large.png"))
            }
        }
    }

    @Test("«Проверить» (#657): список и «Всё проверено», светлая и тёмная, обычный и крупный шрифт")
    func reviewScreens() async throws {
        let folder = try #require(Self.folder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let review = HomeSummary.make(Self.input(review: true), now: Self.now).review
        for (name, shown) in [("HomeReviewList", review), ("HomeReviewDone", HomeReview.empty)] {
            for style in [UIUserInterfaceStyle.light, .dark] {
                let theme = style == .dark ? "Dark" : ""
                let screen = NavigationStack { HomeReviewScreen(review: shown) }
                try await render(screen, style: style, type: .large, height: 844,
                                 to: folder.appending(path: "\(name)\(theme).png"))
                try await render(screen, style: style, type: .accessibility2, height: 1_400,
                                 to: folder.appending(path: "\(name)\(theme)Large.png"))
            }
        }
    }

    private func shot(
        _ summary: HomeSummary, style: UIUserInterfaceStyle, type: DynamicTypeSize, height: CGFloat, to file: URL
    ) async throws {
        let screen = TabView {
            HomeScreen(state: .ready(summary), refresh: {}, openSettings: {}, openRecords: {}, openCapture: {})
                .tabItem { Label("Главная", systemImage: "house") }
            Color.clear.tabItem { Label("Записи", systemImage: "list.bullet") }
        }
        .captureAccessory { CaptureAccessoryField(phase: .idle, openField: {}, toggleVoice: {}) }
        try await render(screen, style: style, type: type, height: height, to: file)
    }

    private func render(
        _ content: some View, style: UIUserInterfaceStyle, type: DynamicTypeSize, height: CGFloat, to file: URL
    ) async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: height)
        window.overrideUserInterfaceStyle = style
        let screen = content
            .tint(.primary)
            .environment(\.dynamicTypeSize, type)
        window.rootViewController = UIHostingController(rootView: screen)
        window.isHidden = false
        try await Task.sleep(for: .milliseconds(800))
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        try #require(image.pngData()).write(to: file)
    }
}
