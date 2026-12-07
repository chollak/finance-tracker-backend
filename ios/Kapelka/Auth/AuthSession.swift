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
    /// «Выйти», or another session began (#467): the screens drop what they show of the session before — «Записи»
    /// of another account must not stay on screen. A session the server closed keeps them (#499).
    private let sessionChanged: @MainActor () -> Void

    /// Whose the session is was found in Keychain: the app coming on screen does not read it again (#659). It changes
    /// only with a sign-in or its end, which reset this.
    @ObservationIgnored private var accountKnown = false

    init(client: SignInClient, sessionChanged: @escaping @MainActor () -> Void = {}) {
        self.client = client
        self.sessionChanged = sessionChanged
        isSignedIn = client.session != nil
    }

    func signedIn(_ user: SessionUser) {
        sessionChanged()
        accountKnown = false
        self.user = user
        isSignedIn = true
        endedByServer = false
    }

    /// The server no longer takes the session, and the client has forgotten it (`SignInClient.forget(ifStill:)`). Only
    /// the session goes: what waits in the queue stays and is sent with the token. A session on the phone now is a
    /// newer sign-in — what ended was the one before it (#467). The screens keep what they show: it is the copy of the
    /// same account, read without a session (#499); a sign-in of another account erases it and tells them.
    func ended() {
        guard client.session == nil else { return }
        accountKnown = false
        user = nil
        isSignedIn = false
        endedByServer = true
    }

    /// «Выйти»: the phone forgets the session, the screens drop its list, then the server closes it
    /// (`SignInClient.signOut`). The screens forget after Keychain (#475): a refresh started in between has no session
    /// to go with.
    func signOut() async {
        let left = await client.leave()
        accountKnown = false
        sessionChanged()
        await client.close(left)
        user = nil
        isSignedIn = false
        endedByServer = false
    }

    /// «Удалить мои данные» (#786): the server deletes everything of the person first; only after its yes the phone
    /// signs out as «Выйти» does — the session, the copy of the records and the session's operations go. A refusal or no
    /// network throws and changes nothing on the phone. A 401 ends the session as any screen's does.
    func deleteMyData() async throws(SignInFailure) {
        do {
            try await client.deleteMyData()
        } catch .signedOut {
            ended()
            throw .signedOut
        }
        await signOut()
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

    /// A session opened before #467 does not know whose it is, and without that the copy of «Записи» is not kept: the
    /// app asks the server once it is active (#475), not only when the settings open.
    func learnAccount() async {
        guard isSignedIn, !accountKnown else { return }
        guard client.account == nil else {
            accountKnown = true
            return
        }
        await loadUser()
    }

    /// Keychain opens only after the first unlock: a launch before it is caught up when the app comes on screen.
    func appBecameActive() {
        guard !isSignedIn, client.session != nil else { return }
        isSignedIn = true
    }
}
