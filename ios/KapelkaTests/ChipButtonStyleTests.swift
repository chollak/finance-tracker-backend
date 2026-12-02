import Foundation
import Testing
import UIKit
@testable import Kapelka

/// The filter chips of «Записи» after Pastel (`docs/pastel/components/FilterChips.md`, #483): off — `card` with `ink`,
/// on — `primary` with `on-primary`. The colours come from `docs/pastel/tokens.json`, so a token or a chip painted
/// otherwise fails; the text must stay readable on its chip in both themes.
@Suite("Записи: чипы фильтров")
struct ChipButtonStyleTests {
    @Test("выключенный — card с ink, включённый — primary с on-primary, как в токенах")
    func matchesTokens() throws {
        let tokens = try PastelTokens.colors()
        let expected: [(isOn: Bool, text: String, background: String)] = [
            (false, "ink", "card"), (true, "on-primary", "primary"),
        ]
        for (isOn, text, background) in expected {
            let colors = ChipButtonStyle.colors(isOn: isOn)
            for (token, pair) in [(text, colors.text), (background, colors.background)] {
                let value = try #require(tokens[token], "нет токена \(token)")
                #expect(PastelTokens.hex(pair.light) == value.light, "\(token), светлая")
                #expect(PastelTokens.hex(pair.dark) == value.dark, "\(token), тёмная")
            }
        }
    }

    @Test("подпись читается на чипе в обеих темах", arguments: [UIUserInterfaceStyle.light, .dark])
    func textContrast(style: UIUserInterfaceStyle) {
        for isOn in [false, true] {
            let colors = ChipButtonStyle.colors(isOn: isOn)
            let ratio = PastelTokens.contrast(colors.text, on: colors.background, style: style)
            #expect(ratio >= 4.5, "\(isOn ? "включённый" : "выключенный"): \(ratio):1")
        }
    }
}
