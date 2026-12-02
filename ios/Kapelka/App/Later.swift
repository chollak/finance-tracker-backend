import Foundation

/// A value made after the closures that read it: the sign-in tells the copy who signed in, and the copy is built from
/// the queue, which is built after the sign-in (`AppServices.live`). Set once at launch.
final class Later<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Value?

    var value: Value? {
        lock.withLock { stored }
    }

    func set(_ value: Value) {
        lock.withLock { stored = value }
    }
}
