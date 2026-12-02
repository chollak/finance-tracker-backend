import Foundation

/// «The server no longer takes the session» from the records client, which is built with the services before any screen,
/// to the screen's `AuthSession` (#454). The client has forgotten the session by then; the screen shows the sign-in.
final class SessionEnds: Sendable {
    let stream: AsyncStream<Void>
    private let continuation: AsyncStream<Void>.Continuation

    init() {
        (stream, continuation) = AsyncStream.makeStream(bufferingPolicy: .bufferingNewest(1))
    }

    func ended() {
        continuation.yield()
    }
}
