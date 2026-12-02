import Foundation

/// The two cookies of the sign-in through the bot (FT-128, #454), as the browser gets them: `daftar_login` — the login
/// this phone waits for, `daftar_session` — its session. The server sends them in `Set-Cookie`; the app keeps their
/// values in Keychain (`SessionKeychain`) and sends them back in a `Cookie` header itself. URLSession keeps no cookie
/// (`URLSessionTransport`), so nothing of them lands in a cookie storage.
enum SessionCookie: String, Sendable, CaseIterable {
    /// The names are the browser's, kept on purpose (CLAUDE.md, «Product name»).
    case login = "daftar_login"
    case session = "daftar_session"

    /// The value this answer sets; nil when it does not set the cookie, or clears it (an empty value).
    func value(in response: HTTPURLResponse) -> String? {
        response.value(forHTTPHeaderField: "Set-Cookie").flatMap(value(inHeader:))
    }

    /// URLSession joins several `Set-Cookie` with «, ». An `Expires` date holds a comma too, but a part after it never
    /// starts with a cookie's name; a value is base64url (`cryptoSecrets.ts`), with neither comma nor semicolon.
    func value(inHeader header: String) -> String? {
        let prefix = "\(rawValue)="
        for part in header.split(separator: ",") {
            let cookie = part.trimmingCharacters(in: .whitespaces)
            guard cookie.hasPrefix(prefix) else { continue }
            let value = cookie.dropFirst(prefix.count).prefix { $0 != ";" }
            return value.isEmpty ? nil : String(value)
        }
        return nil
    }
}

extension URLRequest {
    /// The one cookie this request needs: the login routes read `daftar_login`, every other route `daftar_session`.
    mutating func send(_ cookie: SessionCookie, value: String) {
        setValue("\(cookie.rawValue)=\(value)", forHTTPHeaderField: "Cookie")
    }
}
