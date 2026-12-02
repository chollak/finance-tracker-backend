import Foundation
@testable import Kapelka

/// The sign-in client over a scripted server and a Keychain service of its own (#454). Each suite names its own
/// service and runs `.serialized`, cleaning the items before and after.
struct SignInHarness {
    let transport: FakeTransport
    let keychain: SessionKeychain
    let client: SignInClient

    /// `forgotten`: what «Выйти» takes besides Keychain — in the app, the copy and the session's operations (#481).
    /// `signedIn`: who the server named at the sign-in.
    init(
        service: String,
        replies: [FakeTransport.Reply] = [],
        address: URL? = TestSettings.address,
        forgotten: @escaping @Sendable () async -> Void = {},
        signedIn: @escaping @Sendable (String) async -> Void = { _ in }
    ) {
        transport = FakeTransport(replies)
        keychain = SessionKeychain(service: service)
        client = SignInClient(
            address: { address },
            transport: transport,
            keychain: keychain,
            forgotten: forgotten,
            signedIn: signedIn
        )
    }

    func clean() {
        try? keychain.deleteAll()
    }
}

/// What the server answers on `/api/auth/*` (`docs/pastel/api.md`, «Вход в браузере через бота»).
enum SignInReply {
    static let loginSecret = "LoginSecret_0123456789abcdefghijklmnopqrstu"
    static let sessionSecret = "SessionSecret_0123456789abcdefghijklmnopqr"
    /// The session of a sign-in after it (#467): another account, or the same one again.
    static let newerSessionSecret = "NewerSession_0123456789abcdefghijklmnopqr"
    static let link = "https://t.me/KapelkaBot?start=login_Tok3n"
    static let expiresAt = "2026-12-02T14:47:00.000Z"

    static let pendingBody = """
        {"success":true,"data":{"status":"pending","link":"\(link)","expiresAt":"\(expiresAt)"},\
        "timestamp":"2026-12-02T14:42:00.000Z"}
        """

    static func statusBody(_ status: String) -> String {
        #"{"success":true,"data":{"status":"\#(status)"},"timestamp":"2026-12-02T14:42:00.000Z"}"#
    }

    static let userBody = """
        {"success":true,"data":{"user":{"telegramId":"597843119","firstName":"Шукур","username":"shukur"}},\
        "timestamp":"2026-12-02T14:42:00.000Z"}
        """

    /// `POST /api/auth/web-login`: 201, the link, and the login's secret in a cookie.
    static let started: FakeTransport.Reply = .http(
        201,
        body: pendingBody,
        headers: ["Set-Cookie": "daftar_login=\(loginSecret); Max-Age=600; Path=/api/auth; HttpOnly; SameSite=Lax"]
    )

    static func status(_ status: String) -> FakeTransport.Reply {
        .http(200, body: statusBody(status))
    }

    /// `POST /api/auth/session`: the session in its cookie, the login's cleared.
    static let opened: FakeTransport.Reply = .http(
        201,
        body: userBody,
        headers: ["Set-Cookie": "daftar_session=\(sessionSecret); Max-Age=2592000; Path=/api; HttpOnly; SameSite=Lax, "
            + "daftar_login=; Path=/api/auth; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax"]
    )

    static let notConfirmed: FakeTransport.Reply = .http(
        409,
        body: #"{"success":false,"error":{"code":"LOGIN_NOT_CONFIRMED","message":"Login is not confirmed"}}"#
    )

    static let unavailable: FakeTransport.Reply = .http(
        503,
        body: #"{"success":false,"error":{"code":"LOGIN_UNAVAILABLE","message":"Login through the bot is unavailable"}}"#
    )

    static let signedOut: FakeTransport.Reply = .http(
        401,
        body: #"{"success":false,"error":"Authentication required","code":"AUTH_REQUIRED"}"#
    )

    static let signedOutBody: FakeTransport.Reply = .http(200, body: #"{"success":true,"data":{"signedOut":true}}"#)
}
