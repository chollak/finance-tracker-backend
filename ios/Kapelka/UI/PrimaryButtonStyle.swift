import SwiftUI
import UIKit

/// The few Pastel colours the app paints itself (`docs/pastel/tokens.json`; `PrimaryButtonStyleTests` holds them to
/// it): a light and a dark value, picked by the theme on screen.
struct PastelColor {
    let light: UInt32
    let dark: UInt32

    static let primary = PastelColor(light: 0x141416, dark: 0xF4F4F6)
    static let onPrimary = PastelColor(light: 0xFFFFFF, dark: 0x141416)
    static let track = PastelColor(light: 0xE7E7EC, dark: 0x26272B)
    static let segOff = PastelColor(light: 0x5D5D66, dark: 0xB0B0B8)

    var uiColor: UIColor {
        let light = Self.color(light)
        let dark = Self.color(dark)
        return UIColor { $0.userInterfaceStyle == .dark ? dark : light }
    }

    var color: Color { Color(uiColor: uiColor) }

    private static func color(_ rgb: UInt32) -> UIColor {
        UIColor(
            red: CGFloat((rgb >> 16) & 0xFF) / 255,
            green: CGFloat((rgb >> 8) & 0xFF) / 255,
            blue: CGFloat(rgb & 0xFF) / 255,
            alpha: 1
        )
    }
}

/// The main button after Pastel (`docs/pastel/components/Button.md`, the Mini App's `Button`): a pill the width of the
/// screen, at least 56 points high, `primary` with `on-primary` — dark with white text in the light theme, light with
/// dark text in the dark one; inactive — `track` with `seg-off`. Not `.borderedProminent`: under the app's
/// black-or-white tint it paints its text white on white in the dark theme (#486). Larger type wraps the label and
/// grows the button.
struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.bold))
            .multilineTextAlignment(.center)
            .foregroundStyle((isEnabled ? PastelColor.onPrimary : .segOff).color)
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 56)
            .background((isEnabled ? PastelColor.primary : .track).color, in: Capsule())
            .contentShape(Capsule())
            .opacity(configuration.isPressed ? 0.75 : 1)
    }
}

extension ButtonStyle where Self == PrimaryButtonStyle {
    /// The one main button of a screen
    static var pastelPrimary: PrimaryButtonStyle { PrimaryButtonStyle() }
}
