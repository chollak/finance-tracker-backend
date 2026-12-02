import Foundation
import os

/// A call that joined the synchronisation already running waits for its result — or, cancelled, stops waiting at once
/// with `gaveUp`, and the synchronisation goes on for whoever started it (#493): the background out of its budget does
/// not cut short «потянуть вниз».
enum SyncWait {
    static func result(
        of run: Task<SyncResult, Never>,
        gaveUp: SyncResult = .failed(.later(.noAnswer))
    ) async -> SyncResult {
        let answer = Answer()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                answer.waits(continuation)
                Task { answer.give(await run.value) }
            }
        } onCancel: {
            answer.give(gaveUp)
        }
    }

    /// The first result given reaches the waiting call, the other is dropped; either may come before the call waits.
    private final class Answer: Sendable {
        private struct State {
            var continuation: CheckedContinuation<SyncResult, Never>?
            var result: SyncResult?
        }

        private let state = OSAllocatedUnfairLock(initialState: State())

        func waits(_ continuation: CheckedContinuation<SyncResult, Never>) {
            let ready = state.withLock { state -> SyncResult? in
                guard state.result == nil else { return state.result }
                state.continuation = continuation
                return nil
            }
            if let ready { continuation.resume(returning: ready) }
        }

        func give(_ result: SyncResult) {
            let waiting = state.withLock { state -> CheckedContinuation<SyncResult, Never>? in
                guard state.result == nil else { return nil }
                state.result = result
                defer { state.continuation = nil }
                return state.continuation
            }
            waiting?.resume(returning: result)
        }
    }
}
