import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// Screenshots of «Не уходит» (#610): the card of the last phrase and a row of «Требует внимания», each with «Отправить
/// ещё раз» and «Убрать» — 390 pt, light and dark. Only when asked:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/610-shots ios/scripts/test.sh -only-testing:KapelkaTests/CaptureStuckScreenshotTests
@MainActor
@Suite("Снимки «Не уходит»", .enabled(if: screenshotsFolder != nil))
struct CaptureStuckScreenshotTests {
    private static let now = Date(timeIntervalSince1970: 1_793_266_325)

    private static func stuck(_ text: String, minutesEarlier: Double) -> Capture {
        var capture = Capture(
            clientId: UUID(),
            text: text,
            capturedAt: now.addingTimeInterval(-minutesEarlier * 60),
            timeZoneIdentifier: "Asia/Tashkent"
        )
        capture.state = .stuck
        capture.attempts = CaptureQueue.internalErrorLimit
        capture.internalErrors = CaptureQueue.internalErrorLimit
        capture.mayBeOnServer = true
        return capture
    }

    @Test("карточка и строка — светлая и тёмная")
    func stuckStates() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var state = QueueState()
        state.captures = [Self.stuck("такси 30к", minutesEarlier: 20), Self.stuck("кофе 25к", minutesEarlier: 2)]
        let context = LastPhrase.Context(configured: true, now: Self.now, calendar: .current)
        let phrase = try #require(LastPhrase.of(state, context))
        let rows = CaptureRow.needingAttention(
            state.captures, sendingId: nil, now: Self.now, calendar: .current, excluding: phrase.id
        )
        for style in [UIUserInterfaceStyle.light, .dark] {
            let theme = style == .dark ? "Dark" : ""
            try await shot(phrase, rows, style: style, to: folder.appending(path: "CaptureStuck\(theme).png"))
        }
    }

    private func shot(_ phrase: LastPhrase, _ rows: [CaptureRow], style: UIUserInterfaceStyle, to file: URL) async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 560)
        window.overrideUserInterfaceStyle = style
        let screen = VStack(spacing: 12) {
            LastPhraseCardView(phrase: phrase, open: { _ in }, openSettings: {}, sendNow: {}, retry: { _ in }, delete: { _ in })
            VStack(spacing: 4) {
                ForEach(rows) { row in
                    CaptureRowView(row: row, retry: { _ in }, remove: { _ in }, delete: {}, dismiss: nil)
                }
            }
            .padding(.horizontal, 16)
            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            Spacer(minLength: 0)
        }
        .padding(16)
        .background(PastelColor.background.color)
        .tint(.primary)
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
