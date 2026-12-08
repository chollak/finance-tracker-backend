import SwiftUI
import Testing
@testable import Kapelka

/// One rule for the animations of data (#833): with «Уменьшение движения» a change comes at once.
@Suite("Уменьшение движения")
struct MotionTests {
    @Test("без настройки — анимация как задана, с ней — никакой")
    func rule() {
        #expect(Motion.animation(.snappy, reduceMotion: false) == .snappy)
        #expect(Motion.animation(.snappy, reduceMotion: true) == nil)
        #expect(Motion.animation(nil, reduceMotion: false) == nil)
    }
}
