import Testing
@testable import Kapelka

/// How a press feels (#824): a card shrinks a touch and dims; with «Уменьшение движения» nothing moves.
@Suite("Отклик на нажатие")
struct PressFeelTests {
    @Test("нажатая карточка сжимается чуть-чуть и темнеет, отпущенная — как была")
    func pressed() {
        #expect(PressFeel.scale(pressed: true, reduceMotion: false) == PressFeel.pressedScale)
        #expect(PressFeel.pressedScale < 1 && PressFeel.pressedScale >= 0.95)
        #expect(PressFeel.opacity(pressed: true) < 1)
        #expect(PressFeel.scale(pressed: false, reduceMotion: false) == 1)
        #expect(PressFeel.opacity(pressed: false) == 1)
    }

    @Test("при «Уменьшении движения» не сжимается, только темнеет")
    func reduceMotion() {
        #expect(PressFeel.scale(pressed: true, reduceMotion: true) == 1)
        #expect(PressFeel.opacity(pressed: true) < 1)
    }
}
