import Foundation
import Security

/// One generic password in Keychain: the capture token (`KeychainTokenStore`) and the session's secrets
/// (`SessionKeychain`, #454). Readable after the first unlock, so the background refresh can send while the phone is
/// locked; `ThisDeviceOnly` keeps it out of backups. Keychain keeps it across reinstalls of the same bundle id.
struct KeychainItem: Sendable {
    let service: String
    let account: String

    func read() throws(SettingsError) -> String? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            guard let data = result as? Data else { return nil }
            return String(data: data, encoding: .utf8)
        case errSecItemNotFound:
            return nil
        default:
            throw .keychain(status)
        }
    }

    func save(_ value: String) throws(SettingsError) {
        let values: [String: Any] = [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let updated = SecItemUpdate(baseQuery as CFDictionary, values as CFDictionary)
        switch updated {
        case errSecSuccess:
            return
        case errSecItemNotFound:
            let added = SecItemAdd(baseQuery.merging(values) { $1 } as CFDictionary, nil)
            guard added == errSecSuccess else { throw .keychain(added) }
        default:
            throw .keychain(updated)
        }
    }

    /// No item is no error: the item is gone either way.
    func delete() throws(SettingsError) {
        let status = SecItemDelete(baseQuery as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw .keychain(status) }
    }

    /// The item itself, for every query; the tests read its attributes through it.
    var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }
}
