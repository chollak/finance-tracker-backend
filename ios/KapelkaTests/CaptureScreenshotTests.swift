import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// Screenshots of «Записать» in Pastel (#652, #655, #908) to hold against the boards «Главная» (the field at the bottom,
/// the chips over it), «Голосовой ввод», «Голос без связи», «Нет доступа к микрофону»: empty, listening, sending,
/// written under an earlier phrase, waiting without a connection — folded and open —, the microphone refused, typing —
/// 390 pt, light and dark, the usual type and the large. Only when asked:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/652-shots ios/scripts/test.sh -only-testing:KapelkaTests/CaptureScreenshotTests
@MainActor
@Suite("Снимки листа записи", .enabled(if: screenshotsFolder != nil))
struct CaptureScreenshotTests {
    private static let now = Date(timeIntervalSince1970: 1_793_266_325)

    private struct Variant {
        let name: String
        var voice = CaptureVoice()
        var phrase: LastPhrase?
        var rows: [CaptureRow] = []
        var text = ""
        var earlier: [LastPhrase] = []
        var showsAttention = false
    }

    /// The chips of a month of habits: lunch, taxi, coffee, groceries.
    private static let chips: [QuickChip] = {
        func category(_ id: String, _ name: String, _ color: String) -> CopyCategory {
            CopyCategory(id: id, type: .expense, name: name, color: color, isHidden: false, isOther: false, sortOrder: 0,
                         presetKey: nil, seq: 1)
        }
        func often(_ category: String, _ note: String, _ amount: Int, _ count: Int) -> FrequentRecord {
            FrequentRecord(categoryId: category, note: note, amountMinor: amount, currency: "UZS", accountId: "card", count: count)
        }
        return QuickChips.make(
            frequent: [often("cafe", "Обед", 4_500_000, 9), often("taxi", "Такси", 1_800_000, 7),
                       often("cafe", "Кофе", 2_500_000, 6), often("food", "Продукты", 15_000_000, 4)],
            categories: [category("cafe", "Кафе", "rose"), category("taxi", "Транспорт", "sky"), category("food", "Продукты", "peach")],
            accounts: [],
            defaultAccountId: nil
        )
    }()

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

        var coffee = Capture(clientId: UUID(), text: "кофе 45", capturedAt: now.addingTimeInterval(-120),
                             timeZoneIdentifier: "Asia/Tashkent")
        coffee.state = .sent
        coffee.attempts = 1
        coffee.reply = try CaptureReplyBodies.reply(CaptureReplyBodies.coffee)
        var coffeeState = QueueState()
        coffeeState.captures = [coffee]
        var sending = QueueState()
        sending.captures = [Capture(clientId: UUID(), text: "хлеб 12к, бензин 300к", capturedAt: now,
                                    timeZoneIdentifier: "Asia/Tashkent")]

        let heard = "кофе 25к, такси до работы 18 тысяч наличными"
        return [
            Variant(name: "CaptureEmpty"),
            Variant(name: "CaptureListening", voice: CaptureVoice(phase: .listening, transcript: { heard })),
            Variant(name: "CaptureSending", phrase: try #require(LastPhrase.of(sending, context))),
            Variant(name: "CaptureWritten", phrase: try #require(LastPhrase.of(writtenState, context)),
                    earlier: [try #require(LastPhrase.of(coffeeState, context))]),
            Variant(name: "CaptureOffline", phrase: offlinePhrase, rows: offlineRows),
            Variant(name: "CaptureOfflineOpen", phrase: offlinePhrase, rows: offlineRows, showsAttention: true),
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
        let screen = CaptureScreen(
            voice: variant.voice,
            phrase: variant.phrase,
            rows: variant.rows,
            listOffersSendNow: CaptureRow.listOffersSendNow(
                variant.rows, cardOffers: variant.phrase?.offersSendNow == true, configured: true, tokenRefused: false
            ),
            actions: CaptureActions(),
            close: {},
            chips: Self.chips,
            text: variant.text,
            earlier: variant.earlier,
            showsAttention: variant.showsAttention
        ) {
            EmptyView()
        }
        .tint(.primary)
        .environment(\.dynamicTypeSize, type)
        window.rootViewController = UIHostingController(rootView: screen)
        window.isHidden = false
        try await Task.sleep(for: .milliseconds(1_000))
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        try #require(image.pngData()).write(to: file)
    }
}
