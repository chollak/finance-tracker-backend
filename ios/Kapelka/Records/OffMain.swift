import Foundation
import os

/// Work over the whole history — the index of «Записи», a search, Home's summary (#658, `ios/UX.md` «Без лагов»):
/// never on the main thread, whatever the caller's isolation. A detached task, so a later change of the default
/// isolation of `nonisolated async` functions cannot bring it back to main.
enum OffMain {
    static func run<Value: Sendable>(
        _ probe: OffMainProbe? = nil,
        _ work: @escaping @Sendable () -> Value
    ) async -> Value {
        let task = Task.detached(priority: .userInitiated) {
            probe?.ran(onMain: isMainThread())
            return work()
        }
        // A detached task does not share the caller's cancellation: passed on, so the work can stop early
        return await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
    }

    /// Synchronous: `Thread.isMainThread` is not available in an async context.
    private static func isMainThread() -> Bool {
        Thread.isMainThread
    }
}

/// What the tests see of `OffMain` (#658): how many pieces of work ran and how many of them on the main thread — a
/// test fails when the work goes back to main.
final class OffMainProbe: Sendable {
    private let counts = OSAllocatedUnfairLock(initialState: (runs: 0, onMain: 0))

    init() {}

    func ran(onMain: Bool) {
        counts.withLock { counts in
            counts.runs += 1
            if onMain { counts.onMain += 1 }
        }
    }

    var runs: Int { counts.withLock { $0.runs } }
    var onMain: Int { counts.withLock { $0.onMain } }
}
