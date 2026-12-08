import SwiftUI

/// One rule for every animation of a data change (#833): with «Уменьшение движения» the change comes at once.
/// `.motion(.snappy, value: x)` in place of `.animation(.snappy, value: x)`; the press of a button has its own rule
/// (`PressFeel`), the symbols and the numbers (`contentTransition`) follow the transaction's animation and so this one.
extension View {
    func motion<V: Equatable>(_ animation: Animation?, value: V) -> some View {
        modifier(MotionModifier(animation: animation, value: value))
    }
}

private struct MotionModifier<V: Equatable>: ViewModifier {
    let animation: Animation?
    let value: V
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.animation(Motion.animation(animation, reduceMotion: reduceMotion), value: value)
    }
}

/// The rule itself, a pure value for the tests.
enum Motion {
    static func animation(_ animation: Animation?, reduceMotion: Bool) -> Animation? {
        reduceMotion ? nil : animation
    }
}
