import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// Screenshots of the card «Последняя фраза» with what the server did not write (#558): «кофе 25к, машина 1.2 млрд,
/// такси», a phrase only of refusals and a repeat after a lost answer — 390 pt, light and dark. Only when asked:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/558-shots ios/scripts/test.sh -only-testing:KapelkaTests/LastPhraseScreenshotTests
@MainActor
@Suite("Снимки карточки последней фразы", .enabled(if: screenshotsFolder != nil))
struct LastPhraseScreenshotTests {
    private static let now = Date(timeIntervalSince1970: 1_793_266_325)

    private static func card(_ text: String, _ reply: CaptureReply) throws -> LastPhrase {
        var capture = Capture(clientId: UUID(), text: text, capturedAt: now, timeZoneIdentifier: "Asia/Tashkent")
        capture.state = .sent
        capture.attempts = 1
        capture.reply = reply
        var state = QueueState()
        state.captures = [capture]
        return try #require(LastPhrase.of(state, LastPhrase.Context(configured: true, now: now, calendar: .current)))
    }

    @Test("отказ сервера, только отказ, повтор — светлая и тёмная")
    func cards() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let partly = try CaptureReplyBodies.reply(CaptureReplyBodies.coffeeAndCarNotWritten)
        let mixed = CaptureReply(
            status: partly.status, title: partly.title, summary: partly.summary, records: partly.records,
            withoutAmount: [CapturedWithoutAmount(description: "такси", category: "Транспорт")],
            notWritten: partly.notWritten
        )
        let repeated = try CaptureReplyBodies.reply(CaptureReplyBodies.coffeeRepeated)
        let variants: [(String, LastPhrase)] = [
            // #937: one record — the amount large, the words under it, «Изменить» and «Отменить» in a row below
            ("LastPhraseWritten", try Self.card("кофе 45", try CaptureReplyBodies.reply(CaptureReplyBodies.coffee))),
            ("LastPhrasePayment", try Self.card(
                "KORZINKA 24", try CaptureReplyBodies.reply(CaptureReplyBodies.paymentFromDocs)
            )),
            ("LastPhraseNotWritten", try Self.card("кофе 25к, машина 1.2 млрд, такси", mixed)),
            ("LastPhraseOnlyNotWritten", try Self.card(
                "машина 1.2 млрд", try CaptureReplyBodies.reply(CaptureReplyBodies.carOnlyNotWritten)
            )),
            ("LastPhraseAssistant", try Self.card(
                "удали вчерашнее такси", try CaptureReplyBodies.reply(CaptureReplyBodies.deleteTaxiCommand)
            )),
            ("LastPhraseRepeat", try Self.card("кофе 45", CaptureReply(
                status: .saved, title: "Записал", summary: "", records: repeated.records.map(\.undeleted), repeated: true
            ))),
        ]
        for (name, phrase) in variants {
            for style in [UIUserInterfaceStyle.light, .dark] {
                let theme = style == .dark ? "Dark" : ""
                try await shot(phrase, style: style, to: folder.appending(path: "\(name)\(theme).png"))
            }
        }
    }

    private func shot(_ phrase: LastPhrase, style: UIUserInterfaceStyle, to file: URL) async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 520)
        window.overrideUserInterfaceStyle = style
        let screen = VStack {
            LastPhraseCardView(
                phrase: phrase, open: { _ in }, openSettings: {}, sendNow: {}, retry: { _ in }, delete: { _ in },
                edit: { _ in }
            )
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

private extension CapturedRecord {
    /// The repeat's record as written, not deleted: the card says «Записал», with the footnote under it.
    var undeleted: CapturedRecord {
        CapturedRecord(
            id: id, type: type, amountMinor: amountMinor, currency: currency, categoryId: categoryId, category: category,
            accountId: accountId, accountName: accountName, description: description, needsReview: needsReview,
            assumptions: assumptions, deletedAt: nil
        )
    }
}
