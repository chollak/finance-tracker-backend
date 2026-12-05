import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// The record card as a real sheet in a window (#664): the bridge stands in front of SwiftUI's delegate of its
/// presentation, and a refused swipe over changes shows «Отменить правки?». With `TEST_RUNNER_KAPELKA_SCREENSHOTS` the
/// question is shot, light and dark:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/664-shots ios/scripts/test.sh -only-testing:KapelkaTests/DiscardChangesSheetTests
@MainActor
@Suite("Карточка записи листом: «Отменить правки?» (#664)", .serialized)
struct DiscardChangesSheetTests {
    @Test("свайп без правок уходит SwiftUI; с правками — вопрос над карточкой", arguments: [UIUserInterfaceStyle.light, .dark])
    func asksOverChanges(style: UIUserInterfaceStyle) async throws {
        let harness = try OfflineHarness()
        defer { withExtendedLifetime(harness) {} }
        try await harness.seeded()
        let list = harness.makeList()
        await list.reload()
        list.openCard(for: "rec-1")
        let card = try #require(list.card)

        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.overrideUserInterfaceStyle = style
        window.rootViewController = UIHostingController(rootView: Host(card: card).tint(.primary))
        window.isHidden = false
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(1_000))

        let sheet = try #require(window.rootViewController?.presentedViewController)
        let presentation = try #require(sheet.presentationController)
        #expect(presentation.delegate is DismissAttemptRelay)
        #expect(!sheet.isModalInPresentation)

        card.setAmount(3_000_000)
        try await Task.sleep(for: .milliseconds(300))
        #expect(sheet.isModalInPresentation)
        presentation.delegate?.presentationControllerDidAttemptToDismiss?(presentation)
        try await Task.sleep(for: .milliseconds(800))

        let question = try #require(sheet.presentedViewController as? UIAlertController)
        #expect(question.title == DiscardChangesText.title)
        #expect(question.actions.map(\.title) == [DiscardChangesText.discard, DiscardChangesText.keep])
        #expect(list.card != nil)

        if let folder = screenshotsFolder {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            let name = "664-DiscardQuestion\(style == .dark ? "Dark" : "").png"
            try #require(image.pngData()).write(to: folder.appending(path: name))
        }
        question.dismiss(animated: false)
        sheet.dismiss(animated: false)
    }
}

/// A screen with the card's sheet open on it, as «Записи» shows it.
private struct Host: View {
    let card: RecordCard
    @State private var shown = true

    var body: some View {
        Color.clear
            .sheet(isPresented: $shown) {
                RecordCardSheet(card: card)
            }
    }
}
