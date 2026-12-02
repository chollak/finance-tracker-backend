import Foundation
import Testing
import UIKit
@testable import Kapelka

/// Home's colours are Pastel's (#482): a token changed in `docs/pastel/tokens.json` and not here fails; the text on the
/// card, the tiles and the category circles stays readable in both themes.
@Suite("Цвета главной")
struct HomePaletteTests {
    private static let themed: [(token: String, pair: PastelColor)] = [
        ("bg", .background), ("card", .card), ("muted", .muted), ("on-primary-muted", .onPrimaryMuted),
        ("hero-fill", .heroFill), ("income", .income),
    ]

    @Test("цвета с темой — те же, что в токенах Пастели")
    func matchesTokens() throws {
        let tokens = try PastelTokens.colors()
        for (token, pair) in Self.themed {
            let expected = try #require(tokens[token], "нет токена \(token)")
            #expect(PastelTokens.hex(pair.light) == expected.light, "\(token), светлая")
            #expect(PastelTokens.hex(pair.dark) == expected.dark, "\(token), тёмная")
        }
    }

    @Test("пастели и их чернила — те же, что в токенах")
    func pastelsMatchTokens() throws {
        let data = try Data(contentsOf: PastelTokens.repository.appendingPathComponent("docs/pastel/tokens.json"))
        let root = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let color = try #require(root["color"] as? [String: Any])
        let tokens = try #require(color["tokens"] as? [[String: Any]])
        let plain = Dictionary(uniqueKeysWithValues: tokens.compactMap { token -> (String, String)? in
            guard let name = token["name"] as? String, let value = token["value"] as? String else { return nil }
            return (name, value.lowercased())
        })
        for name in ["mint", "peach", "sky", "lilac", "butter", "rose", "sand", "mist"] {
            #expect(PastelTokens.hex(PastelColor.pastel(name).light) == plain["pastel-\(name)"], "\(name)")
        }
        #expect(PastelTokens.hex(PastelColor.pastelInk.light) == plain["pastel-ink"])
        #expect(PastelTokens.hex(PastelColor.mintInk.light) == plain["mint-ink"])
        #expect(PastelTokens.hex(PastelColor.peachInk.light) == plain["peach-ink"])
    }

    @Test("текст читается: на карточке баланса, плитках, кружках категорий, доход на карточке",
          arguments: [UIUserInterfaceStyle.light, .dark])
    func contrast(style: UIUserInterfaceStyle) {
        #expect(PastelTokens.contrast(.onPrimary, on: .primary, style: style) >= 4.5)
        #expect(PastelTokens.contrast(.onPrimaryMuted, on: .primary, style: style) >= 4.5)
        #expect(PastelTokens.contrast(.mintInk, on: .pastel("mint"), style: style) >= 4.5)
        #expect(PastelTokens.contrast(.peachInk, on: .pastel("peach"), style: style) >= 4.5)
        #expect(PastelTokens.contrast(.muted, on: .card, style: style) >= 4.5)
        #expect(PastelTokens.contrast(.income, on: .card, style: style) >= 4.5)
        for name in ["mint", "peach", "sky", "lilac", "butter", "rose", "sand", "mist"] {
            #expect(PastelTokens.contrast(.pastelInk, on: .pastel(name), style: style) >= 4.5, "\(name)")
        }
    }
}
