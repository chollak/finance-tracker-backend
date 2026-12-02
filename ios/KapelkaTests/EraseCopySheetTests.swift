import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// The confirmation of «Стереть записи с телефона» (#508): a Pastel sheet from the bottom, not a system dialog.
@MainActor
@Suite("Стереть записи: шторка подтверждения (#508)")
struct EraseCopySheetTests {
    @Test("шторка говорит, что сотрётся и что останется; «Стереть» и «Отмена»")
    func copy() {
        #expect(EraseCopySheet.title == "Стереть записи с телефона?")
        #expect(EraseCopySheet.erased.contains("правки, которые ждут входа"))
        #expect(EraseCopySheet.erased.contains("На сервере записи останутся"))
        #expect(EraseCopySheet.kept.contains("Фразы и оплаты Apple\u{00A0}Pay"))
        #expect(EraseCopySheet.kept.contains("токен"))
        #expect(EraseCopySheet.confirm == "Стереть")
        #expect(EraseCopySheet.dismiss == "Отмена")
    }

    @Test("половина экрана, при крупном шрифте — весь")
    func detents() {
        #expect(EraseCopySheet.detents(at: .large) == [.medium])
        #expect(EraseCopySheet.detents(at: .xxxLarge) == [.medium])
        #expect(EraseCopySheet.detents(at: .accessibility2) == [.large])
    }

    @Test("«Стереть» и «Отмена» вызывают своё действие")
    func actions() throws {
        var calls: [String] = []
        let sheet = EraseCopySheet(erase: { calls.append("erase") }, cancel: { calls.append("cancel") })
        sheet.erase()
        sheet.cancel()
        #expect(calls == ["erase", "cancel"])
    }

    /// Run only when asked:
    ///
    ///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/508-shots ios/scripts/test.sh -only-testing:KapelkaTests/EraseCopySheetTests
    @Test("снимки: светлая и тёмная, обычный и крупный шрифт", .enabled(if: screenshotsFolder != nil))
    func screenshots() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let version = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        for style in [UIUserInterfaceStyle.light, .dark] {
            let theme = style == .dark ? "Dark" : ""
            try await shot(style: style, type: .large, to: folder.appending(path: "EraseSheet\(theme)-iOS\(version).png"))
            try await shot(style: style, type: .accessibility2,
                           to: folder.appending(path: "EraseSheet\(theme)Large-iOS\(version).png"))
        }
    }

    private func shot(style: UIUserInterfaceStyle, type: DynamicTypeSize, to file: URL) async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.overrideUserInterfaceStyle = style
        let settings = NavigationStack {
            Form {
                Section {
                    Text("Вы не вошли")
                        .foregroundStyle(.secondary)
                    Button(AccountSection.eraseButton, role: .destructive) {}
                } header: {
                    Text("Аккаунт")
                }
            }
            .navigationTitle("Настройки")
            .navigationBarTitleDisplayMode(.inline)
        }
        .sheet(isPresented: .constant(true)) {
            EraseCopySheet(erase: {}, cancel: {})
                .environment(\.dynamicTypeSize, type)
        }
        .tint(.primary)
        .environment(\.dynamicTypeSize, type)
        window.rootViewController = UIHostingController(rootView: settings)
        window.isHidden = false
        try await Task.sleep(for: .milliseconds(1_200))
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        try #require(image.pngData()).write(to: file)
    }
}
