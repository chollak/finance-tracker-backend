import Foundation
import Testing
import UIKit
@testable import Kapelka

/// The main button after Pastel (`docs/pastel/components/Button.md`): `primary` with `on-primary`, inactive — `track`
/// with `seg-off`, in both themes (#486). The colours come from `docs/pastel/tokens.json`, so a token changed there and
/// not here fails; the text must stay readable on its button in the light and the dark theme.
@Suite("Главная кнопка")
struct PrimaryButtonStyleTests {
    private static let pairs: [(token: String, pair: PastelColor)] = [
        ("primary", .primary), ("on-primary", .onPrimary), ("track", .track), ("seg-off", .segOff),
    ]

    @Test("цвета — те же, что в токенах Пастели")
    func matchesTokens() throws {
        let tokens = try PastelTokens.colors()
        for (token, pair) in Self.pairs {
            let expected = try #require(tokens[token], "нет токена \(token)")
            #expect(PastelTokens.hex(pair.light) == expected.light, "\(token), светлая")
            #expect(PastelTokens.hex(pair.dark) == expected.dark, "\(token), тёмная")
        }
    }

    @Test("подпись читается на кнопке в обеих темах", arguments: [UIUserInterfaceStyle.light, .dark])
    func textContrast(style: UIUserInterfaceStyle) {
        let active = PastelTokens.contrast(PastelColor.onPrimary, on: PastelColor.primary, style: style)
        let inactive = PastelTokens.contrast(PastelColor.segOff, on: PastelColor.track, style: style)
        #expect(active >= 4.5, "активная: \(active):1")
        #expect(inactive >= 4.5, "неактивная: \(inactive):1")
    }

    @Test("кнопка меняет цвет с темой: в тёмной светлая, в светлой тёмная")
    func followsTheme() {
        let light = PastelTokens.rgb(PastelColor.primary.uiColor, style: .light)
        let dark = PastelTokens.rgb(PastelColor.primary.uiColor, style: .dark)
        #expect(PastelTokens.luminance(light) < 0.05)
        #expect(PastelTokens.luminance(dark) > 0.8)
    }

    /// The app's tint is black-or-white (`RootView`): `.borderedProminent` paints its label white on white in the dark
    /// theme, as the sign-in button did (#486). The main button is `.pastelPrimary`.
    @Test("в приложении нет .borderedProminent")
    func noBorderedProminent() throws {
        let files = try PastelTokens.appFiles()
        #expect(files.count > 50)
        let offenders = try files.filter { file in
            try SwiftLiterals.code(of: String(contentsOf: file, encoding: .utf8)).contains(".borderedProminent")
        }
        #expect(offenders.isEmpty, "\(offenders.map(\.lastPathComponent))")
    }
}
