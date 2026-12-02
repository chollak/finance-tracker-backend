import Foundation
import Testing
import UIKit
@testable import Kapelka

/// The main button after Pastel (`docs/pastel/components/Button.md`): `primary` with `on-primary`, inactive — `track`
/// with `seg-off`, in both themes (#486). The colours come from `docs/pastel/tokens.json`, so a token changed there and
/// not here fails; the text must stay readable on its button in the light and the dark theme.
@Suite("Главная кнопка")
struct PrimaryButtonStyleTests {
    private static let repository = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

    private static let pairs: [(token: String, pair: PastelColor)] = [
        ("primary", .primary), ("on-primary", .onPrimary), ("track", .track), ("seg-off", .segOff),
    ]

    @Test("цвета — те же, что в токенах Пастели")
    func matchesTokens() throws {
        let tokens = try Self.tokenColors()
        for (token, pair) in Self.pairs {
            let expected = try #require(tokens[token], "нет токена \(token)")
            #expect(Self.hex(pair.light) == expected.light, "\(token), светлая")
            #expect(Self.hex(pair.dark) == expected.dark, "\(token), тёмная")
        }
    }

    @Test("подпись читается на кнопке в обеих темах", arguments: [UIUserInterfaceStyle.light, .dark])
    func textContrast(style: UIUserInterfaceStyle) {
        let active = Self.contrast(PastelColor.onPrimary, on: PastelColor.primary, style: style)
        let inactive = Self.contrast(PastelColor.segOff, on: PastelColor.track, style: style)
        #expect(active >= 4.5, "активная: \(active):1")
        #expect(inactive >= 4.5, "неактивная: \(inactive):1")
    }

    @Test("кнопка меняет цвет с темой: в тёмной светлая, в светлой тёмная")
    func followsTheme() {
        let light = Self.rgb(PastelColor.primary.uiColor, style: .light)
        let dark = Self.rgb(PastelColor.primary.uiColor, style: .dark)
        #expect(Self.luminance(light) < 0.05)
        #expect(Self.luminance(dark) > 0.8)
    }

    /// The app's tint is black-or-white (`RootView`): `.borderedProminent` paints its label white on white in the dark
    /// theme, as the sign-in button did (#486). The main button is `.pastelPrimary`.
    @Test("в приложении нет .borderedProminent")
    func noBorderedProminent() throws {
        let app = Self.repository.appendingPathComponent("ios/Kapelka")
        let walker = try #require(FileManager.default.enumerator(at: app, includingPropertiesForKeys: nil))
        let files = walker.compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
        #expect(files.count > 50)
        let offenders = try files.filter { file in
            try SwiftLiterals.code(of: String(contentsOf: file, encoding: .utf8)).contains(".borderedProminent")
        }
        #expect(offenders.isEmpty, "\(offenders.map(\.lastPathComponent))")
    }

    // MARK: - Helpers

    private static func tokenColors() throws -> [String: (light: String, dark: String)] {
        let data = try Data(contentsOf: repository.appendingPathComponent("docs/pastel/tokens.json"))
        var found: [String: (light: String, dark: String)] = [:]
        func walk(_ node: Any) {
            if let object = node as? [String: Any] {
                if let name = object["name"] as? String, let value = object["value"] as? [String: String],
                   let light = value["light"], let dark = value["dark"] {
                    found[name] = (light.lowercased(), dark.lowercased())
                }
                object.values.forEach(walk)
            } else if let array = node as? [Any] {
                array.forEach(walk)
            }
        }
        walk(try JSONSerialization.jsonObject(with: data))
        return found
    }

    private static func hex(_ value: UInt32) -> String { String(format: "#%06x", value) }

    private static func rgb(_ color: UIColor, style: UIUserInterfaceStyle) -> [CGFloat] {
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
        color.resolvedColor(with: UITraitCollection(userInterfaceStyle: style))
            .getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        return [red, green, blue]
    }

    /// WCAG relative luminance
    private static func luminance(_ rgb: [CGFloat]) -> Double {
        let linear = rgb.map { channel -> Double in
            let value = Double(channel)
            return value <= 0.03928 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
    }

    private static func contrast(_ text: PastelColor, on background: PastelColor, style: UIUserInterfaceStyle) -> Double {
        let first = luminance(rgb(text.uiColor, style: style))
        let second = luminance(rgb(background.uiColor, style: style))
        return (max(first, second) + 0.05) / (min(first, second) + 0.05)
    }
}
