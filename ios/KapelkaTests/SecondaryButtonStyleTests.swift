import Foundation
import Testing
import UIKit
@testable import Kapelka

/// The secondary button after Pastel (`docs/pastel/components/Button.md`, «Вторичная»): `track` with `ink`, inactive —
/// `track` with `seg-off`, in both themes (#488). «Настройки», «Повторить» and «Вернуть» were `.bordered`, whose text and
/// background take the app's black-or-white tint.
@Suite("Вторичная кнопка")
struct SecondaryButtonStyleTests {
    @Test("цвет подписи — тот же, что в токенах Пастели")
    func matchesTokens() throws {
        let ink = try #require(try PastelTokens.colors()["ink"], "нет токена ink")
        #expect(PastelTokens.hex(PastelColor.ink.light) == ink.light)
        #expect(PastelTokens.hex(PastelColor.ink.dark) == ink.dark)
    }

    @Test("подпись читается на кнопке в обеих темах", arguments: [UIUserInterfaceStyle.light, .dark])
    func textContrast(style: UIUserInterfaceStyle) {
        let active = PastelTokens.contrast(PastelColor.ink, on: PastelColor.track, style: style)
        let inactive = PastelTokens.contrast(PastelColor.segOff, on: PastelColor.track, style: style)
        #expect(active >= 7, "активная: \(active):1")
        #expect(inactive >= 4.5, "неактивная: \(inactive):1")
    }

    @Test("кнопка видна на фоне экрана в обеих темах", arguments: [UIUserInterfaceStyle.light, .dark])
    func standsOut(style: UIUserInterfaceStyle) {
        // `track` on the screen: not the same colour as the system background it sits on
        let track = PastelTokens.rgb(PastelColor.track.uiColor, style: style)
        let background = PastelTokens.rgb(UIColor.systemBackground, style: style)
        #expect(track != background)
    }

    /// `.bordered` takes the app's black-or-white tint; the secondary button is `.pastelSecondary`. `.borderedProminent`
    /// is held off by `PrimaryButtonStyleTests`.
    @Test("в приложении нет .bordered")
    func noBordered() throws {
        let files = try PastelTokens.appFiles()
        #expect(files.count > 50)
        let offenders = try files.filter { file in
            let code = SwiftLiterals.code(of: try String(contentsOf: file, encoding: .utf8))
            return code.replacingOccurrences(of: ".borderedProminent", with: "").contains(".bordered")
        }
        #expect(offenders.isEmpty, "\(offenders.map(\.lastPathComponent))")
    }
}
