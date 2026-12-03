import Foundation
import Network

/// The network path: `true` when there is a connection.
protocol PathWatching: Sendable {
    func start(onChange: @escaping @Sendable (Bool) -> Void)
}

final class NetworkPathWatcher: PathWatching, @unchecked Sendable {
    // NWPathMonitor is used only through its own queue
    private let monitor = NWPathMonitor()
    private let callbacks = DispatchQueue(label: "kapelka.network-path")

    func start(onChange: @escaping @Sendable (Bool) -> Void) {
        monitor.pathUpdateHandler = { path in onChange(path.status == .satisfied) }
        monitor.start(queue: callbacks)
    }
}

/// Sends the queue each time a connection appears while the app runs — Wi-Fi, mobile data, or Tailscale switching
/// on, which iOS reports as a new path. There is no signal for «the PC woke up», so every new path is one more try;
/// with nothing pending it costs no request.
struct AutoSender: Sendable {
    let watcher: any PathWatching
    let queue: CaptureQueue
    /// After the queue: the copy comes up to the server (#481, at most once in 10 s by itself).
    var onConnected: @Sendable () async -> Void = {}
    /// How a path was taken: `false` at once without a connection, `true` after the queue and `onConnected`. A seam for
    /// the tests (#564), which wait for it instead of a sleep; the app passes nothing.
    var handled: @Sendable (_ sent: Bool) -> Void = { _ in }

    func start() {
        watcher.start { [queue, onConnected, handled] satisfied in
            guard satisfied else {
                handled(false)
                return
            }
            Task {
                await queue.flush()
                await onConnected()
                handled(true)
            }
        }
    }
}
