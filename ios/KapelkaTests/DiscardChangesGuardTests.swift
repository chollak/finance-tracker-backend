import Testing
import UIKit
@testable import Kapelka

/// «Отменить правки?» on a swipe down (#664): the delegate the bridge puts in front of SwiftUI's hears the refused
/// swipe and hands everything else on, so the sheet's binding still follows its dismissal.
@MainActor
@Suite("Лист с правками: «Отменить правки?» на свайп (#664)")
struct DiscardChangesGuardTests {
    private func presentation() -> (UIPresentationController, SwiftUIDelegate, DismissAttemptRelay) {
        let presentation = UIPresentationController(presentedViewController: UIViewController(), presenting: nil)
        let swiftUI = SwiftUIDelegate()
        presentation.delegate = swiftUI
        let relay = DismissAttemptRelay()
        relay.install(on: presentation)
        return (presentation, swiftUI, relay)
    }

    @Test("свайп при правках — вопрос листа, SwiftUI его не получает")
    func asks() {
        let (presentation, swiftUI, relay) = presentation()
        var asked = 0
        relay.attempted = { asked += 1 }

        presentation.delegate?.presentationControllerDidAttemptToDismiss?(presentation)

        #expect(asked == 1)
        #expect(swiftUI.calls.isEmpty)
    }

    @Test("без правок — попытка уходит SwiftUI, как без моста")
    func passesOnWithoutChanges() {
        let (presentation, swiftUI, relay) = presentation()
        relay.attempted = nil

        presentation.delegate?.presentationControllerDidAttemptToDismiss?(presentation)

        #expect(swiftUI.calls == ["attempt"])
    }

    @Test("закрытие и прочее уходят SwiftUI: привязка листа следует за ним")
    func forwardsTheRest() {
        let (presentation, swiftUI, relay) = presentation()
        defer { withExtendedLifetime(relay) {} }

        #expect(presentation.delegate === relay)
        presentation.delegate?.presentationControllerWillDismiss?(presentation)
        presentation.delegate?.presentationControllerDidDismiss?(presentation)
        #expect(presentation.delegate?.presentationControllerShouldDismiss?(presentation) == false)

        #expect(swiftUI.calls == ["willDismiss", "didDismiss", "shouldDismiss"])
    }

    @Test("пока идёт запрос, лист не закрывается свайпом и ничего не спрашивает (#670)")
    func lockedHoldsWithoutAsking() {
        let locked = DiscardSwipe(isChanged: true, locked: true)
        #expect(locked.holds)
        #expect(!locked.asks)
        #expect(DiscardSwipe(isChanged: false, locked: true).holds)

        let changed = DiscardSwipe(isChanged: true, locked: false)
        #expect(changed.holds)
        #expect(changed.asks)
        let plain = DiscardSwipe(isChanged: false, locked: false)
        #expect(!plain.holds)
        #expect(!plain.asks)
    }

    @Test("установка второй раз не оборачивает сам мост")
    func installsOnce() {
        let (presentation, swiftUI, relay) = presentation()

        relay.install(on: presentation)

        #expect(relay.next === swiftUI)
        #expect(presentation.delegate === relay)
    }
}

/// Stands for SwiftUI's own delegate of the sheet.
private final class SwiftUIDelegate: NSObject, UIAdaptivePresentationControllerDelegate {
    var calls: [String] = []

    func presentationControllerShouldDismiss(_ presentation: UIPresentationController) -> Bool {
        calls.append("shouldDismiss")
        return false
    }

    func presentationControllerWillDismiss(_ presentation: UIPresentationController) {
        calls.append("willDismiss")
    }

    func presentationControllerDidDismiss(_ presentation: UIPresentationController) {
        calls.append("didDismiss")
    }

    func presentationControllerDidAttemptToDismiss(_ presentation: UIPresentationController) {
        calls.append("attempt")
    }
}
