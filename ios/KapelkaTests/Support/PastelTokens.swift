import Foundation
import UIKit
@testable import Kapelka

/// Pastel's colour tokens as `docs/pastel/tokens.json` holds them, and the WCAG contrast of two app colours in a theme:
/// the button styles' tests hold `PastelColor` to the tokens and their text to 4.5:1 (#486, #488).
enum PastelTokens {
    static let repository = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

    /// `name` → its light and dark value, lowercased `#rrggbb`
    static func colors() throws -> [String: (light: String, dark: String)] {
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

    static func hex(_ value: UInt32) -> String { String(format: "#%06x", value) }

    static func rgb(_ color: UIColor, style: UIUserInterfaceStyle) -> [CGFloat] {
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
        color.resolvedColor(with: UITraitCollection(userInterfaceStyle: style))
            .getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        return [red, green, blue]
    }

    /// WCAG relative luminance
    static func luminance(_ rgb: [CGFloat]) -> Double {
        let linear = rgb.map { channel -> Double in
            let value = Double(channel)
            return value <= 0.03928 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
    }

    static func contrast(_ text: PastelColor, on background: PastelColor, style: UIUserInterfaceStyle) -> Double {
        let first = luminance(rgb(text.uiColor, style: style))
        let second = luminance(rgb(background.uiColor, style: style))
        return (max(first, second) + 0.05) / (min(first, second) + 0.05)
    }

    /// The app's Swift files under `ios/Kapelka`
    static func appFiles() throws -> [URL] {
        let app = repository.appendingPathComponent("ios/Kapelka")
        guard let walker = FileManager.default.enumerator(at: app, includingPropertiesForKeys: nil) else { return [] }
        return walker.compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
    }
}
