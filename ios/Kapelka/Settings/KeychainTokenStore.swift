import Foundation

/// The capture token as one generic password in Keychain (`KeychainItem`) — never in `UserDefaults`, files or logs.
struct KeychainTokenStore: Sendable {
    static let app = KeychainTokenStore(service: "kapelka.capture-token")

    let service: String
    let account = "SHORTCUT_CAPTURE_TOKEN"

    private var item: KeychainItem {
        KeychainItem(service: service, account: account)
    }

    func read() throws(SettingsError) -> String? {
        try item.read()
    }

    func save(_ token: String) throws(SettingsError) {
        try item.save(token)
    }

    /// Not private: the tests clean the item up and read its attributes through it
    /// (`KapelkaTests/Support/KeychainTestItem.swift`); the app does neither.
    var baseQuery: [String: Any] {
        item.baseQuery
    }
}
