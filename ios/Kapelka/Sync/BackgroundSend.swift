import Foundation
import os

/// `BGTaskScheduler` behind a seam for the tests.
protocol RefreshScheduling: Sendable {
    func submit(identifier: String, earliestBeginDate: Date) throws
    func cancel(identifier: String)
}

/// Sending from the background through `BGAppRefreshTask`. iOS picks the moment and promises none; this asks for one
/// while anything waits and stops asking when the queue is empty.
struct BackgroundSend: Sendable {
    /// Also in `BGTaskSchedulerPermittedIdentifiers` (`Config/Info.plist`).
    static let taskIdentifier = "kapelka.send-queue"
    /// The earliest moment to ask for; iOS usually comes later.
    static let earliestDelay: TimeInterval = 15 * 60

    private static let logger = Logger(subsystem: "kapelka", category: "background")

    let queue: CaptureQueue
    let scheduler: any RefreshScheduling
    /// The copy's synchronisation after the queue, within the same budget (#481).
    var sync: @Sendable () async -> Void = {}
    /// The operations of the copy go only with the session: without one they do not keep the refresh asked for.
    var hasSession: @Sendable () -> Bool = { true }
    var now: @Sendable () -> Date = { Date() }
    /// iOS gives a refresh about 30 s; one that runs out of it gets fewer refreshes later. A sleeping PC answers
    /// nothing until the 60 s timeout, so the pass stops on its own before that.
    var budget: Duration = .seconds(25)

    func schedule() async {
        let state = await queue.state()
        let waiting = state.captures.contains { $0.state == .pending } || (!state.operations.isEmpty && hasSession())
        guard waiting else {
            scheduler.cancel(identifier: Self.taskIdentifier)
            return
        }
        do {
            try scheduler.submit(identifier: Self.taskIdentifier, earliestBeginDate: now().addingTimeInterval(Self.earliestDelay))
        } catch {
            // The simulator has no background refresh and says so here
            Self.logger.error("Background refresh not scheduled: \(error.localizedDescription, privacy: .public)")
        }
    }

    /// The app left the screen (`AppModel.appMovedToBackground`): what the microphone heard is written first, then the
    /// queue goes within the same budget as a refresh. iOS gives about 30 s there too: a pass it cut short would end
    /// without the notice of what it wrote before (FT-253), and a sleeping PC keeps a request open for 60 s.
    func afterLeaving(_ wrapUp: @escaping @Sendable () async -> Void) async {
        await wrapUp()
        await run()
    }

    /// The refresh itself. Out of time, iOS cancels the task: the pass stops and the record in flight stays pending.
    /// This refresh's own call is cancelled first, so it does not start the stopped run again. Another call still waiting
    /// (a new network path) may; iOS then suspends the app mid-request, and the record goes again later with the same
    /// `clientId`.
    func run() async {
        let sending = Task { [queue, sync] in
            await queue.flush()
            guard !Task.isCancelled else { return }
            await sync()
        }
        let deadline = Task { [queue, budget] in
            try await Task.sleep(for: budget)
            sending.cancel()
            await queue.cancelSending()
        }
        await withTaskCancellationHandler {
            await sending.value
        } onCancel: { [queue] in
            sending.cancel()
            Task { await queue.cancelSending() }
        }
        deadline.cancel()
        await schedule()
    }
}
