import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// Screenshots of the record card (#653) to hold against the boards «Карточка операции», «Карточка · правка суммы»,
/// «Карточка · выбор категории», «Карточка · выбор даты», «Карточка · тёмная» — 390 pt, light and dark, the usual type
/// and the large. They run only when asked:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/653-shots ios/scripts/test.sh -only-testing:KapelkaTests/RecordCardScreenshotTests
@MainActor
@Suite("Снимки карточки записи", .enabled(if: screenshotsFolder != nil))
struct RecordCardScreenshotTests {
    @Test("карточка, сумма, категория, дата — светлая и тёмная, обычный и крупный шрифт")
    func screens() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let harness = try OfflineHarness()
        defer { withExtendedLifetime(harness) {} }
        await harness.server.putCategory("cat-cafe-rose", name: "Ресторан", color: "rose")
        await harness.server.putCategory("cat-taxi", name: "Транспорт", color: "sky")
        await harness.server.putAccount("acc-cash", name: "Наличные")
        // The test clock is 2026-10-29 in Tashkent: the record is «Вчера»
        try await harness.seeded([
            CopyFixtures.record(
                "rec-1", seq: 0, amountMinor: 14_500_000, categoryId: "cat-cafe-rose", description: "Обед с командой",
                date: "2026-10-28"
            ),
        ])
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tashkent")!
        let list = harness.makeList(calendar: calendar)
        await list.reload()

        for style in [UIUserInterfaceStyle.light, .dark] {
            let theme = style == .dark ? "Dark" : ""
            for (type, size, height) in [(DynamicTypeSize.large, "", CGFloat(844)), (.accessibility2, "Large", 1_500)] {
                for step in [nil, RecordCard.Step.amount, .category, .date] {
                    list.openCard(for: "rec-1")
                    let card = try #require(list.card)
                    let name = "653-Card\(step.map { "\($0)".capitalized } ?? "")\(theme)\(size).png"
                    try await shot(card, step: step, style: style, type: type, height: height, to: folder.appending(path: name))
                }
            }
        }
    }

    private func shot(
        _ card: RecordCard, step: RecordCard.Step?, style: UIUserInterfaceStyle, type: DynamicTypeSize, height: CGFloat,
        to file: URL
    ) async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: height)
        window.overrideUserInterfaceStyle = style
        let screen = Group {
            if let step {
                NavigationStack {
                    RecordCardStepView(card: card, step: step, path: .constant([step]))
                }
            } else {
                RecordCardSheet(card: card)
            }
        }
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
