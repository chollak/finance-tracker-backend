import SwiftUI
import UIKit

extension View {
    /// A sheet with changes not saved (#664, `ios/UX.md`): a swipe down does not close it but asks «Отменить правки?» —
    /// «Отменить правки» drops them through `discard`, «Продолжить правку» leaves the sheet as it is. Without changes
    /// the swipe closes it as usual. SwiftUI only blocks the swipe (`interactiveDismissDisabled`); the attempt itself
    /// comes from UIKit's `presentationControllerDidAttemptToDismiss`, through `DismissAttemptBridge`. `locked` — a
    /// request is out (#670): the swipe does not close the sheet and asks nothing, there is nothing to drop yet.
    func confirmsDiscardingChanges(
        _ isChanged: Bool, locked: Bool = false, discard: @escaping () -> Void
    ) -> some View {
        modifier(DiscardChangesGuard(isChanged: isChanged, locked: locked, discard: discard))
    }
}

/// What the sheet asks after a swipe down over changes not saved.
enum DiscardChangesText {
    static let title = "Отменить правки?"
    static let discard = "Отменить правки"
    static let keep = "Продолжить правку"
}

/// What a swipe down does to the sheet (#664, #670).
struct DiscardSwipe: Equatable {
    let isChanged: Bool
    let locked: Bool

    /// The swipe does not close the sheet: changes not saved, or a request out.
    var holds: Bool { isChanged || locked }
    /// The swipe asks «Отменить правки?»: only over changes, and not while a request is out — nothing to drop yet.
    var asks: Bool { isChanged && !locked }
}

private struct DiscardChangesGuard: ViewModifier {
    let isChanged: Bool
    let locked: Bool
    let discard: () -> Void

    @State private var asks = false

    func body(content: Content) -> some View {
        let swipe = DiscardSwipe(isChanged: isChanged, locked: locked)
        return content
            .interactiveDismissDisabled(swipe.holds)
            .background {
                DismissAttemptBridge(isOn: swipe.asks) { asks = true }
                    .frame(width: 0, height: 0)
                    .accessibilityHidden(true)
            }
            .confirmationDialog(DiscardChangesText.title, isPresented: $asks, titleVisibility: .visible) {
                Button(DiscardChangesText.discard, role: .destructive, action: discard)
                Button(DiscardChangesText.keep, role: .cancel) {}
            }
    }
}

/// Hears the swipe down UIKit refused (`isModalInPresentation`) on the sheet this view is inside. SwiftUI is the
/// presentation controller's delegate and needs it — the sheet's binding follows `presentationControllerDidDismiss` —
/// so the bridge puts a delegate in front of SwiftUI's that hands every other call on to it.
struct DismissAttemptBridge: UIViewControllerRepresentable {
    let isOn: Bool
    let attempted: () -> Void

    func makeUIViewController(context: Context) -> Probe {
        Probe()
    }

    func updateUIViewController(_ probe: Probe, context: Context) {
        probe.relay.attempted = isOn ? attempted : nil
        probe.install()
    }

    /// A view controller with no view of its own: it only finds the sheet it is shown in.
    final class Probe: UIViewController {
        let relay = DismissAttemptRelay()

        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            install()
        }

        /// Into the sheet's presentation controller, once in the hierarchy; again if SwiftUI set its delegate anew.
        func install() {
            guard let presentation = presentedAncestor?.presentationController else { return }
            relay.install(on: presentation)
        }

        /// The top view controller of this one's tree, when it is presented: `presentationController` of one that is not
        /// would make a new controller instead of finding the sheet's.
        private var presentedAncestor: UIViewController? {
            var top: UIViewController = self
            while let parent = top.parent {
                top = parent
            }
            return top.presentingViewController == nil ? nil : top
        }
    }
}

/// The delegate the bridge puts in front of SwiftUI's: the refused swipe is its own, everything else goes on to the
/// delegate it replaced.
@MainActor
final class DismissAttemptRelay: NSObject, UIAdaptivePresentationControllerDelegate {
    /// Called on a refused swipe; `nil` — nothing to ask.
    var attempted: (() -> Void)?
    /// SwiftUI's delegate: held by SwiftUI, weakly here, as the presentation controller holds it. UIKit asks
    /// `responds(to:)` on the main thread only; the Objective-C override cannot say so.
    nonisolated(unsafe) private(set) weak var next: (any UIAdaptivePresentationControllerDelegate)?

    func install(on presentation: UIPresentationController) {
        guard presentation.delegate !== self else { return }
        next = presentation.delegate
        presentation.delegate = self
    }

    func presentationControllerDidAttemptToDismiss(_ presentation: UIPresentationController) {
        if let attempted {
            attempted()
        } else {
            next?.presentationControllerDidAttemptToDismiss?(presentation)
        }
    }

    nonisolated override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || (next?.responds(to: selector) ?? false)
    }

    nonisolated override func forwardingTarget(for selector: Selector!) -> Any? {
        guard let next, next.responds(to: selector) else { return super.forwardingTarget(for: selector) }
        return next
    }
}
