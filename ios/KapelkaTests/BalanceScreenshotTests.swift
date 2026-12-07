import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// Screenshots of «Сверить остаток» (#640) to hold against the board «Сверить остаток» (`design/index.md`): 390 pt, light
/// and dark, the usual type and an accessibility size. They run only when asked:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/640-shots ios/scripts/test.sh -only-testing:KapelkaTests/BalanceScreenshotTests
@MainActor
@Suite("Снимки сверки остатка", .enabled(if: screenshotsFolder != nil))
struct BalanceScreenshotTests {
    private static let target = BalanceTarget(id: "card", name: "Карта TBC", currency: "UZS", balanceMinor: 318_000_000)
    private static let adjuster = BalanceAdjuster(
        adjust: { _, balance in BalanceAdjustment(moveId: "m1", balanceMinor: balance, differenceMinor: balance - 318_000_000) },
        undo: { _ in }
    )

    @Test("лист сверки: пусто и с поправкой, «Готово» со сверенным счётом — светлая и тёмная, обычный и крупный шрифт")
    func screens() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

        let typed = BalanceCorrection(target: Self.target, adjuster: Self.adjuster)
        typed.type("3230000")
        var committed = StatementCommitted()
        committed.expense = .init(count: 11, amountMinor: 182_400_000)
        committed.accounts = [
            StatementCommitted.Account(id: "card", name: "Карта TBC", balanceMinor: 318_000_000),
            StatementCommitted.Account(id: "uzcard", name: "Uzcard", balanceMinor: 61_250_000),
        ]
        let done = StatementFlow.Done(committed: committed, takenOtherwise: 0)

        let screens: [(String, () -> AnyView)] = [
            ("BalanceEmpty", { AnyView(BalanceCorrectionSheet(
                correction: BalanceCorrection(target: Self.target, adjuster: Self.adjuster), saved: { _ in })) }),
            ("BalanceTyped", { AnyView(BalanceCorrectionSheet(correction: typed, saved: { _ in })) }),
            ("BalanceDone", { AnyView(DoneChecked(done: done)) }),
        ]
        for (name, view) in screens {
            for style in [UIUserInterfaceStyle.light, .dark] {
                for large in [false, true] {
                    let file = "640-\(name)\(style == .dark ? "Dark" : "")\(large ? "Large" : "").png"
                    try await shot(view(), style: style, large: large, to: folder.appending(path: file))
                }
            }
        }
    }

    @Test("#670: карточка баланса со сверенным счётом и «Вернуть», длинный остаток крупным шрифтом")
    func homeScreens() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

        let long = BalanceCorrection(target: Self.target, adjuster: Self.adjuster)
        long.type("32300000")
        let screens: [(String, () -> AnyView)] = [
            ("HomeChecked", { AnyView(HomeCardChecked()) }),
            ("BalanceLong", { AnyView(BalanceCorrectionSheet(correction: long, saved: { _ in })) }),
        ]
        for (name, view) in screens {
            for style in [UIUserInterfaceStyle.light, .dark] {
                for large in [false, true] {
                    let file = "670-\(name)\(style == .dark ? "Dark" : "")\(large ? "Large" : "").png"
                    try await shot(view(), style: style, large: large, to: folder.appending(path: file))
                }
            }
        }
    }

    private func shot(_ view: AnyView, style: UIUserInterfaceStyle, large: Bool, to file: URL) async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.overrideUserInterfaceStyle = style
        window.rootViewController = UIHostingController(
            rootView: view.tint(.primary).environment(\.dynamicTypeSize, large ? .accessibility2 : .large)
        )
        window.isHidden = false
        try await Task.sleep(for: .milliseconds(800))
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        try #require(image.pngData()).write(to: file)
    }
}

/// «Готово» after «Сверить» of the first account: its new balance, the adjustment and «Вернуть».
private struct DoneChecked: View {
    let done: StatementFlow.Done

    @State private var checks: BalanceChecks = {
        let checks = BalanceChecks(adjuster: BalanceAdjuster(adjust: { _, _ throws(BalanceFailure) in throw .refused }, undo: { _ in }))
        checks.saved(BalanceAdjustment(moveId: "m1", balanceMinor: 323_000_000, differenceMinor: 5_000_000), for: "card")
        return checks
    }()

    var body: some View {
        StatementDoneScreen(
            done: done, subtitle: "Выписка TBC · 18 ноя – 2 дек", firstDay: "2026-11-18", book: StatementBook(),
            checks: checks, close: {}
        )
    }
}

/// The balance card of Home opened, after «Сверить остаток» of the second account (#670): its line and «Вернуть».
private struct HomeCardChecked: View {
    private static func line(_ id: String, _ label: String, _ minor: Int, _ currency: String = "UZS") -> HomeSummary.AccountLine {
        HomeSummary.AccountLine(
            id: id, label: label, value: MoneyText.format(minor: minor, currency: currency), currency: currency,
            balanceMinor: minor
        )
    }

    private static let card: HomeSummary.Card = {
        let main = line("card", "Карта TBC", 318_000_000)
        return HomeSummary.Card(
            title: "Всего на 3 счетах", amount: "4 042 500", unit: "сум",
            accountsLine: HomeSummary.Line(label: "Карта TBC", value: main.value),
            accounts: [main, line("cash", "Наличные", 74_000_000), line("usd", "Доллары", 9_500, "USD")],
            main: nil, missingRateNote: nil,
            share: .share(lead: "В декабре потрачено", percent: "47%", tail: "дохода", bar: 47)
        )
    }()

    @State private var checks: BalanceChecks = {
        let checks = BalanceChecks(adjuster: BalanceAdjuster(adjust: { _, _ throws(BalanceFailure) in throw .refused }, undo: { _ in }))
        checks.saved(BalanceAdjustment(moveId: "m1", balanceMinor: 74_000_000, differenceMinor: -1_500_000), for: "cash")
        return checks
    }()

    var body: some View {
        ScrollView {
            HomeBalanceCard(card: Self.card, check: { _ in }, checks: checks, expanded: true)
                .padding(16)
        }
        .background(PastelColor.background.color.ignoresSafeArea())
    }
}
