import Foundation
import Observation

/// The sign-in screen's steps (#454), as the browser's login (FT-128, `useWebLogin.ts`): «Войти через Telegram» asks
/// the server for a one-time link and opens the chat with the bot; while the screen waits it asks how its login went
/// every 3 seconds and at once when the app comes back from Telegram. «Подтвердить» in the bot — the login becomes the
/// phone's session (`AuthSession.signedIn`); the 5 minutes are over — «Вход не подтвердили»; «Это не я» — the start
/// again, saying why. An app closed while the user was in Telegram goes on waiting for the same login when it opens.
@MainActor
@Observable
final class SignInFlow {
    enum Screen: Equatable {
        /// Asking the server whether a login is already under way.
        case checking
        case start
        case waiting(PendingLogin)
        /// «Подтвердить» was pressed: the session is being taken.
        case signingIn
        case expired
    }

    static let pollInterval: Duration = .seconds(3)

    private(set) var screen: Screen = .checking
    /// The server is asked for a link.
    private(set) var busy = false
    private(set) var notice: SignInNotice?

    private let client: SignInClient
    private let session: AuthSession
    private let open: @MainActor (URL) async -> Bool
    private let pause: @Sendable (Duration) async throws -> Void
    /// One question about the login at a time: the timer and the return from Telegram may meet.
    private var asking = false

    init(
        client: SignInClient,
        session: AuthSession,
        open: @escaping @MainActor (URL) async -> Bool,
        pause: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        self.client = client
        self.session = session
        self.open = open
        self.pause = pause
        notice = session.endedByServer ? .ended : nil
    }

    /// The first look: a login may be under way from before the app was closed.
    func appeared() async {
        guard screen == .checking else { return }
        do {
            await apply(try await client.status())
        } catch {
            screen = .start
        }
    }

    /// «Войти через Telegram» — on the start and after the time ran out. Telegram opens by the link at once.
    func start() async {
        guard !busy else { return }
        busy = true
        notice = nil
        defer { busy = false }
        do {
            let login = try await client.start()
            screen = .waiting(login)
            _ = await open(login.link)
        } catch {
            notice = .startFailed(error)
        }
    }

    /// «Открыть Telegram» on the waiting screen: the chat did not open, or was closed.
    func openTelegram() async {
        guard case let .waiting(login) = screen else { return }
        _ = await open(login.link)
    }

    /// «Отменить вход». The server forgets it too; if that does not arrive, the link simply runs out in 5 minutes.
    func cancel() async {
        screen = .start
        notice = nil
        await client.cancel()
    }

    /// While the waiting screen shows: a question every 3 seconds. The screen runs it in its `.task`, which ends it.
    func keepAsking() async {
        while case .waiting = screen, !Task.isCancelled {
            do {
                try await pause(Self.pollInterval)
            } catch {
                return
            }
            await check()
        }
    }

    /// At once when the app comes back on screen — usually from Telegram — and on each tick of `keepAsking`.
    func check() async {
        guard case .waiting = screen, !asking else { return }
        asking = true
        defer { asking = false }
        // No network: the screen waits and asks again
        guard let status = try? await client.status() else { return }
        await apply(status)
    }

    private func apply(_ status: LoginStatus) async {
        switch status {
        case let .pending(login):
            screen = .waiting(login)
        case .confirmed:
            // A task of its own: the screen's `.task(id: screen)` that asked is cancelled the moment `takeSession`
            // leaves «waiting», and it took the request for the session with it — the server gave the session, the
            // phone never got it, and the next question found no login (UX audit 2026-12-06)
            await Task { await self.takeSession() }.value
        case .expired:
            screen = .expired
        case .rejected:
            screen = .start
            notice = .rejected
        case .none:
            screen = .start
        }
    }

    private func takeSession() async {
        let waiting = screen
        screen = .signingIn
        do {
            session.signedIn(try await client.openSession())
        } catch .notConfirmed {
            // The 5 minutes to take it ran out
            screen = .expired
        } catch .notAllowed {
            screen = .start
            notice = .notAllowed
        } catch {
            // No network or Keychain: the same waiting screen asks again, and the confirmed login is still there
            screen = Self.isWaiting(waiting) ? waiting : .expired
        }
    }

    private static func isWaiting(_ screen: Screen) -> Bool {
        if case .waiting = screen { return true }
        return false
    }
}
