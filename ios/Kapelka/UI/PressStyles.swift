import SwiftUI

/// How a press feels (#824, polish 2026-12-08): what a card, a pill or a row does under the finger, so a tap is felt
/// before anything opens. `.plain` gave nothing at all. A pure value, the tests hold it.
enum PressFeel {
    /// A card or a pill pressed shrinks this much — a touch, not a bounce.
    static let pressedScale: CGFloat = 0.97
    /// …and dims this much.
    static let pressedOpacity: Double = 0.85
    /// A row inside a card is not shrunk (the card would tear): its ground lights up with `track` this much.
    static let rowHighlight: Double = 0.7

    /// With «Уменьшение движения» nothing moves: only the dimming stays.
    static func scale(pressed: Bool, reduceMotion: Bool) -> CGFloat {
        pressed && !reduceMotion ? pressedScale : 1
    }

    static func opacity(pressed: Bool) -> Double {
        pressed ? pressedOpacity : 1
    }

    /// Pressing goes down at once and comes back softly — the system's quick spring.
    static let animation: Animation = .snappy(duration: 0.18)
}

/// A card, a tile, a pill or a circle that is pressed as a whole: it shrinks a little and dims (#824). The label keeps
/// its own colours and shape, as with `.plain`.
struct PressableButtonStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(PressFeel.scale(pressed: configuration.isPressed, reduceMotion: reduceMotion))
            .opacity(PressFeel.opacity(pressed: configuration.isPressed))
            .animation(PressFeel.animation, value: configuration.isPressed)
    }
}

/// A row of a card of rows («Последние операции», «Нужно внимание», «По категориям»): the row's ground lights up while
/// pressed, as a system list's row does (#824). `shape` — the row's own corners, none by default.
struct RowPressButtonStyle: ButtonStyle {
    var cornerRadius: CGFloat = 0

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background {
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .fill(PastelColor.track.color)
                    .opacity(configuration.isPressed ? PressFeel.rowHighlight : 0)
            }
            .animation(PressFeel.animation, value: configuration.isPressed)
    }
}

extension ButtonStyle where Self == PressableButtonStyle {
    /// A card, a tile, a pill or a circle pressed as a whole.
    static var pressable: PressableButtonStyle { PressableButtonStyle() }
}

extension ButtonStyle where Self == RowPressButtonStyle {
    /// A row inside a card of rows.
    static var rowPress: RowPressButtonStyle { RowPressButtonStyle() }

    /// A row inside a card of rows, lit with rounded corners.
    static func rowPress(cornerRadius: CGFloat) -> RowPressButtonStyle { RowPressButtonStyle(cornerRadius: cornerRadius) }
}
