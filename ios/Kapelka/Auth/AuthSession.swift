import Foundation
import Observation

/// Whether the app is signed in through the bot (#454), for the screens that read and change the user's data. The
/// queue, Apple Pay payments and the commands do not look here: they go with the Shortcut token and work signed out.
@MainActor
@Observable
final class AuthSession {
    private(set) var isSignedIn: Bool
    /// Who, for «Аккаунт» in the settings; read after the sign-in and when the settings open.
    private(set) var user: SessionUser?
    /// The session ended by itself — a screen got 401 (the 30 days ran out, or «Выйти» elsewhere), not «Выйти» here:
    /// the sign-in screen says why it is back.
    private(set) var endedByServer = false

    let client: SignInClient

    init(client: SignInClient) {
        self.client = client
        isSignedIn = client.session != nil
    }

    func signedIn(_ user: SessionUser) {
        self.user = user
        isSignedIn = true
        endedByServer = false
    }

    /// A request of a screen got 401. Only the session goes: what waits in the queue stays and is sent with the token.
    func ended() {
        client.forget()
        user = nil
        isSignedIn = false
        endedByServer = true
    }

    /// «Выйти»: the server closes the session, the phone forgets it either way (`SignInClient.signOut`).
    func signOut() async {
        await client.signOut()
        user = nil
        isSignedIn = false
        endedByServer = false
    }

    /// Who is signed in; a session the server no longer takes ends here. No network — the name stays as it was.
    func loadUser() async {
        guard isSignedIn else { return }
        do {
            user = try await client.user()
        } catch .signedOut {
            ended()
        } catch {
            return
        }
    }

    /// Keychain opens only after the first unlock: a launch before it is caught up when the app comes on screen.
    func appBecameActive() {
        guard !isSignedIn, client.session != nil else { return }
        isSignedIn = true
    }
}
