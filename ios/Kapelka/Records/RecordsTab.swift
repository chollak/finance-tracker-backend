import Foundation

/// What the tab «Записи» shows for the session and the copy on the phone (#499, `ios-offline-sync.md`, «Сессия
/// кончилась»): a session the server closed leaves the copy, and the history is read from it — the edits wait in the
/// queue for the sign-in. Only «Выйти» and a sign-in of another account take the copy; without one the tab is the
/// sign-in screen (#454).
enum RecordsTab: Equatable {
    /// Signed in: the history, synchronised with the server.
    case records
    /// No session, a copy on the phone: the history from it, with the note and the way to sign in over it.
    case signedOutCopy
    /// No session and no copy: the sign-in screen in the tab's place.
    case signIn

    static func content(isSignedIn: Bool, hasCopy: Bool) -> RecordsTab {
        if isSignedIn { return .records }
        return hasCopy ? .signedOutCopy : .signIn
    }

    /// The line over the days: there is one to show — but not «Нужно войти · обновлено …» under the sign-in note,
    /// which says it already (PR #505 review).
    static func showsCaption(_ status: RecordsStatus?, signInNote: Bool) -> Bool {
        switch status {
        // Fresh or refreshing says nothing worth a line (#817: «Обновлено только что» went): the pull has its own
        // indicator
        case nil, .refreshing?, .updated?: false
        case .stale(.signedOut, _): !signInNote
        case .stale: true
        }
    }

    /// The note over the history while signed out, on «вы» as the sign-in screen.
    static let signInNote = "Войдите снова, чтобы правки ушли"
    static let signInDetail = "Записи — с телефона. Правки ждут на нём и уйдут на сервер после входа."
    static let signInButton = "Войти через Telegram"
}
