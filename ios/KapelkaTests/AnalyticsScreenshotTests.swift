import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// Screenshots of «Обзор» (#656, #814, #933): the month with «Дальше», a past month, «категория «Кафе»», «первый
/// месяц», «первые дни», «пока пусто», a week and a year — 390 pt, light and dark, the usual type and the large. The
/// numbers are the shared examples' (`analytics-cases.json`), October 14 as on the boards. They run only when asked:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/656-shots ios/scripts/test.sh -only-testing:KapelkaTests/AnalyticsScreenshotTests
@MainActor
@Suite("Снимки аналитики", .enabled(if: screenshotsFolder != nil))
struct AnalyticsScreenshotTests {
    private static func book(_ name: String) throws -> (AnalyticsBook, Int) {
        let file = try AnalyticsCasesFile.load()
        let analytics = try #require(file.cases.first { $0.name.hasPrefix(name) })
        let book = AnalyticsBook.make(
            records: analytics.transactions.map(\.copy),
            categories: analytics.categories.map(\.copy),
            accounts: [CopyFixtures.account("card", seq: 1)],
            usdRate: analytics.usdRate.map {
                .object(["effective": .object(["rateMinor": .number(Double($0.rateMinor)), "source": .string($0.source)])])
            }
        )
        return (book, try #require(DayNumber.of(analytics.today)))
    }

    @Test("обзор: месяц с «Дальше», прошлый месяц, категория, первый месяц, первые дни, пусто, неделя, год")
    func screens() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let (book, today) = try Self.book("the middle of October")
        let (fresh, _) = try Self.book("the first days")
        let august = try #require(DayNumber.of("2026-08-10"))
        let variants: [(String, AnalyticsBook, AnalyticsSpan, Int)] = [
            ("Analytics", book, .month, today),
            ("AnalyticsSeptember", book, .month, try #require(DayNumber.of("2026-09-10"))),
            ("AnalyticsFirstMonth", book, .month, august),
            ("AnalyticsFresh", fresh, .month, today),
            ("AnalyticsEmpty", fresh, .month, today - 30),
            ("AnalyticsWeek", book, .week, today),
            ("AnalyticsYear", book, .year, today),
        ]
        for (name, book, span, day) in variants {
            let period = AnalyticsPeriod.containing(day, span: span)
            let overview = AnalyticsOverview.make(
                book,
                expenses: AnalyticsReport.make(book, kind: .expense, period: period, today: today),
                income: AnalyticsReport.make(book, kind: .income, period: period, today: today)
            )
            // «Дальше» on the first: the forecast and both lines
            let next = name == "Analytics" ? Self.next : AnalyticsNext()
            let actions = name == "Analytics" ? Self.nextActions : AnalyticsActions()
            try await shots(name, height: name == "Analytics" ? 2_300 : 1_800) {
                AnalyticsScreen(state: .ready(overview), span: span, path: .constant([]), actions: actions, next: next)
            }
        }
        let report = AnalyticsReport.make(book, kind: .expense, period: .containing(today, span: .month), today: today)
        let cafe = try #require(AnalyticsCategoryPage.make(book, report: report, key: "cat-cafe"))
        try await shots("AnalyticsCategory", height: 1_400) {
            NavigationStack {
                ScrollView {
                    AnalyticsCategoryContent(page: cafe)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 8)
                }
                .background(PastelColor.background.color.ignoresSafeArea())
                .navigationTitle(cafe.name)
                .navigationBarTitleDisplayMode(.inline)
            }
        }
    }

    private static let next = AnalyticsNext(forecast: MonthForecast(
        title: "К 31 октября останется ≈ 2 140 000 сум",
        detail: "Если тратить, как в октябре, — 548 900 сум в день, и регулярные 450 000 сум. Доходы не учтены",
        isShort: false
    ))

    private static let nextActions = AnalyticsActions(
        regular: { [] },
        ask: AskService(ask: { _ in .failure(.notConfigured) })
    )

    private func shots(_ name: String, height: CGFloat, _ screen: () -> some View) async throws {
        let folder = try #require(screenshotsFolder)
        for style in [UIUserInterfaceStyle.light, .dark] {
            let theme = style == .dark ? "Dark" : ""
            try await shot(screen(), style: style, type: .large, height: height, to: folder.appending(path: "656-\(name)\(theme).png"))
            try await shot(screen(), style: style, type: .accessibility2, height: 2_600,
                           to: folder.appending(path: "656-\(name)\(theme)Large.png"))
        }
    }

    private func shot(
        _ content: some View, style: UIUserInterfaceStyle, type: DynamicTypeSize, height: CGFloat, to file: URL
    ) async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: height)
        window.overrideUserInterfaceStyle = style
        // The third tab: the screen under test
        let screen = TabView(selection: .constant(2)) {
            Color.clear.tabItem { Label("Главная", systemImage: "house") }.tag(0)
            Color.clear.tabItem { Label("Записи", systemImage: "list.bullet") }.tag(1)
            content.tabItem { Label("Обзор", systemImage: "chart.bar") }.tag(2)
        }
        .tint(.primary)
        .environment(\.dynamicTypeSize, type)
        window.rootViewController = UIHostingController(rootView: screen)
        window.isHidden = false
        try await Task.sleep(for: .milliseconds(900))
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        try #require(image.pngData()).write(to: file)
    }
}
