import Foundation

/// The session's secrets in Keychain (#454), one item per cookie (`SessionCookie`): the login this phone waits for —
/// it outlives the app being closed while the user is in Telegram — and the session itself, 30 days. Never in
/// `UserDefaults`, files, logs or URLSession's cookie storage.
struct SessionKeychain: Sendable {
    static let app = SessionKeychain(service: "kapelka.session")
    /// The item of whose session it is (#467): the Telegram id the server named. Not a secret, but it lives and goes
    /// with the session — the copy of «Записи» is kept per account.
    private static let accountItem = "account"

    let service: String

    func item(_ cookie: SessionCookie) -> KeychainItem {
        KeychainItem(service: service, account: cookie.rawValue)
    }

    func read(_ cookie: SessionCookie) throws(SettingsError) -> String? {
        try item(cookie).read()
    }

    func save(_ value: String, as cookie: SessionCookie) throws(SettingsError) {
        try item(cookie).save(value)
    }

    func delete(_ cookie: SessionCookie) throws(SettingsError) {
        try item(cookie).delete()
    }

    func readAccount() throws(SettingsError) -> String? {
        try KeychainItem(service: service, account: Self.accountItem).read()
    }

    func saveAccount(_ telegramId: String) throws(SettingsError) {
        try KeychainItem(service: service, account: Self.accountItem).save(telegramId)
    }

    /// «Выйти» and a session the server no longer takes: nothing of the sign-in stays on the phone.
    func deleteAll() throws(SettingsError) {
        for cookie in SessionCookie.allCases {
            try delete(cookie)
        }
        try KeychainItem(service: service, account: Self.accountItem).delete()
    }
}
