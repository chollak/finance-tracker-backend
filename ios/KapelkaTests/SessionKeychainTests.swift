import Foundation
import Security
import Testing
@testable import Kapelka

/// The session's secrets in Keychain (#454). Keychain needs the app as the test host; one fixed item per cookie, the
/// tests one by one, and the items go in `deinit` after every test.
@Suite("Вход: Keychain", .serialized)
final class SessionKeychainTests {
    private let keychain = SessionKeychain(service: "kapelka.tests.session")

    init() {
        try? keychain.deleteAll()
    }

    deinit {
        try? keychain.deleteAll()
    }

    @Test("сессия и ждущий вход — два отдельных секрета")
    func twoItems() throws {
        #expect(try keychain.read(.session) == nil)
        try keychain.save("login-secret", as: .login)
        try keychain.save("session-secret", as: .session)

        #expect(try keychain.read(.login) == "login-secret")
        #expect(try keychain.read(.session) == "session-secret")

        try keychain.delete(.login)
        #expect(try keychain.read(.login) == nil)
        #expect(try keychain.read(.session) == "session-secret")
    }

    @Test("«Выйти» стирает всё, и пустой Keychain — не ошибка")
    func deleteAll() throws {
        try keychain.save("login-secret", as: .login)
        try keychain.save("session-secret", as: .session)

        try keychain.deleteAll()
        #expect(try keychain.read(.login) == nil)
        #expect(try keychain.read(.session) == nil)
        try keychain.deleteAll()
    }

    @Test("доступна после первой разблокировки и только на этом телефоне, вне UserDefaults")
    func accessibility() throws {
        try keychain.save("session-secret", as: .session)

        var query = keychain.item(.session).baseQuery
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        #expect(SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess)
        let attributes = try #require(result as? [String: Any])
        #expect(attributes[kSecAttrAccessible as String] as? String == kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
        #expect(!UserDefaults.standard.dictionaryRepresentation().values.contains { "\($0)".contains("session-secret") })
    }
}
