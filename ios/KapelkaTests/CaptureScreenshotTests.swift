import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// Screenshots of «Записать» in Pastel (#652) to hold against the boards «Главная» (the field at the bottom), «Голосовой
/// ввод», «Голос без связи», «Нет доступа к микрофону»: empty, listening, written, waiting without a connection, the
/// microphone refused — 390 pt, light and dark, the usual type and the large. Only when asked:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/652-shots ios/scripts/test.sh -only-testing:KapelkaTests/CaptureScreenshotTests
@MainActor
@Suite("Снимки вкладки «Записать»", .enabled(if: screenshotsFolder != nil))
struct CaptureScreenshotTests {
    private static let now = Date(timeIntervalSince1970: 1_793_266_325)

    private struct Variant {
        let name: String
        var voice = CaptureVoice()
        var phrase: LastPhrase?
        var rows: [CaptureRow] = []
        var text = ""
    }

    private static func waiting(_ text: String, minutesEarlier: Double) -> Capture {
        Capture(
            clientId: UUID(),
            text: text,
            capturedAt: now.addingTimeInterval(-minutesEarlier * 60),
            timeZoneIdentifier: "Asia/Tashkent"
        )
    }

    private static func variants() throws -> [Variant] {
        let context = LastPhrase.Context(configured: true, now: now, calendar: .current)

        var written = Capture(clientId: UUID(), text: "хлеб 12к, бензин 300к", capturedAt: now, timeZoneIdentifier: "Asia/Tashkent")
        written.state = .sent
        written.attempts = 1
        written.reply = try CaptureReplyBodies.reply(CaptureReplyBodies.breadAndPetrol)
        var writtenState = QueueState()
        writtenState.captures = [written]

        var offline = QueueState()
        offline.captures = [
            waiting("такси до работы 18 тысяч", minutesEarlier: 30),
            waiting("обед 45к", minutesEarlier: 12),
            waiting("кофе 25к", minutesEarlier: 1),
        ]
        offline.wait = .offline
        let offlinePhrase = try #require(LastPhrase.of(offline, context))
        let offlineRows = CaptureRow.needingAttention(
            offline.captures, sendingId: nil, now: now, calendar: .current, excluding: offlinePhrase.id
        )

        let heard = "кофе 25к, такси до работы 18 тысяч наличными"
        return [
            Variant(name: "CaptureEmpty"),
            Variant(name: "CaptureListening", voice: CaptureVoice(phase: .listening, transcript: { heard })),
            Variant(name: "CaptureWritten", phrase: try #require(LastPhrase.of(writtenState, context))),
            Variant(name: "CaptureOffline", phrase: offlinePhrase, rows: offlineRows),
            Variant(name: "CaptureDenied", voice: CaptureVoice(problem: .microphoneDenied, problemCount: 1)),
            Variant(name: "CaptureTyping", text: "обед 45к"),
        ]
    }

    @Test("пусто, слушаю, записал, без связи, нет микрофона, набор — светлая и тёмная, обычный и крупный шрифт")
    func screens() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for variant in try Self.variants() {
            for style in [UIUserInterfaceStyle.light, .dark] {
                let theme = style == .dark ? "Dark" : ""
                try await shot(variant, style: style, type: .large, height: 844,
                               to: folder.appending(path: "\(variant.name)\(theme).png"))
                try await shot(variant, style: style, type: .accessibility2, height: 1_600,
                               to: folder.appending(path: "\(variant.name)\(theme)Large.png"))
            }
        }
    }

    private func shot(
        _ variant: Variant, style: UIUserInterfaceStyle, type: DynamicTypeSize, height: CGFloat, to file: URL
    ) async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: height)
        window.overrideUserInterfaceStyle = style
        let screen = TabView(selection: .constant(1)) {
            Color.clear.tabItem { Label("Главная", systemImage: "house") }.tag(0)
            CaptureScreen(
                voice: variant.voice,
                phrase: variant.phrase,
                rows: variant.rows,
                listOffersSendNow: CaptureRow.listOffersSendNow(
                    variant.rows, cardOffers: variant.phrase?.offersSendNow == true, configured: true, tokenRefused: false
                ),
                actions: CaptureActions(),
                text: variant.text
            ) {
                EmptyView()
            }
            .tabItem { Label("Записать", systemImage: "mic") }
            .tag(1)
            Color.clear.tabItem { Label("Записи", systemImage: "list.bullet") }.tag(2)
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
