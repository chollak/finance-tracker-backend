import SwiftUI

/// The Pastel colours Home paints (#482, `docs/pastel/tokens.json`; `HomePaletteTests` hold them to it). The pastels are
/// the same in both themes, their text always `pastel-ink`.
extension PastelColor {
    static let background = PastelColor(light: 0xF3F3F5, dark: 0x111214)
    static let card = PastelColor(light: 0xFFFFFF, dark: 0x1B1C1F)
    static let muted = PastelColor(light: 0x6B6B74, dark: 0x9D9DA6)
    static let onPrimaryMuted = PastelColor(light: 0xB5B5BD, dark: 0x5D5D66)
    /// `hero-track` — white at 16% over the dark card, black at 10% over the light one — laid over `primary`.
    static let heroTrack = PastelColor(light: 0x3A3A3B, dark: 0xDCDCDD)
    static let heroFill = PastelColor(light: 0xC9EFD9, dark: 0x141416)
    static let income = PastelColor(light: 0x15803D, dark: 0x6FD59A)

    static let pastelInk = PastelColor(light: 0x141416, dark: 0x141416)
    static let mintInk = PastelColor(light: 0x14532D, dark: 0x14532D)
    static let peachInk = PastelColor(light: 0x7A2E0E, dark: 0x7A2E0E)

    /// The eight colours of categories by their name (`CategoryColor`); an unknown one is `mist`.
    static func pastel(_ name: String) -> PastelColor {
        let value: UInt32 = switch name {
        case "mint": 0xC9EFD9
        case "peach": 0xFFDCC8
        case "sky": 0xCFE3FF
        case "lilac": 0xE3DCFF
        case "butter": 0xFBEFB3
        case "rose": 0xFFD6E0
        case "sand": 0xEDE3D6
        default: 0xE6E6EA
        }
        return PastelColor(light: value, dark: value)
    }
}
