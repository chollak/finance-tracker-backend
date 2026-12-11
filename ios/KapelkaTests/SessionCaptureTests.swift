import Foundation
import Testing
@testable import Kapelka

/// #939: a new person types neither an address nor a token — the address comes with the build, the queue goes with the
/// session of the sign-in through Telegram. The owner's phone keeps its token, as before.
/// A fixed suite and Keychain item, as `SettingsStoreTests`: cleaned before and after every test.
@Suite("Запись со входом через Telegram, без токена (#939)", .serialized)
final class SessionCaptureTests {
    private let suite = "kapelka.tests.session-capture"
    private let tokens = KeychainTokenStore(service: "kapelka.tests.session-capture")

    init() {
        try? tokens.delete()
        UserDefaults.standard.removePersistentDomain(forName: suite)
    }

    deinit {
        try? tokens.delete()
        UserDefaults.standard.removePersistentDomain(forName: suite)
    }

    private func store(builtIn: URL? = nil, session: String? = nil) throws -> SettingsStore {
        let defaults = try #require(UserDefaults(suiteName: suite))
        return SettingsStore(defaults: defaults, tokens: tokens, signatureExpires: nil, builtIn: builtIn, session: { session })
    }

    @Test("адрес сборки: только хост; пустой или неподставленный — адреса нет")
    func builtInHost() {
        #expect(SettingsStore.builtIn("kapelka.example.ts.net")?.absoluteString == "https://kapelka.example.ts.net")
        #expect(SettingsStore.builtIn("") == nil)
        #expect(SettingsStore.builtIn("$(KAPELKA_SERVER_HOST)") == nil)
        #expect(SettingsStore.builtIn(nil) == nil)
    }

    @Test("адрес сборки — пока свой не сохранён; сохранённый важнее")
    func builtInAddress() throws {
        let built = try #require(URL(string: "https://kapelka.example.ts.net"))
        let settings = try store(builtIn: built)
        #expect(settings.address == built)
        #expect(settings.hasBuiltInAddress)
        try settings.save(address: "other.example.ts.net", token: "")
        #expect(settings.address?.absoluteString == "https://other.example.ts.net")
    }

    @Test("без токена очередь идёт с сессией; без сессии — некуда")
    func sessionConfiguration() throws {
        let built = try #require(URL(string: "https://kapelka.example.ts.net"))
        #expect(try store(builtIn: built).configuration() == nil)
        #expect(try !store(builtIn: built).isConfigured)

        let signedIn = try store(builtIn: built, session: "s-1")
        #expect(signedIn.isConfigured)
        #expect(signedIn.configuration() == ServerConfiguration(baseURL: built, token: nil, session: "s-1"))
    }

    @Test("токен владельца важнее сессии")
    func tokenWins() throws {
        let settings = try store(session: "s-1")
        try settings.save(address: "kapelka.example.ts.net", token: TestSettings.token)
        #expect(settings.configuration()?.token == TestSettings.token)
        #expect(settings.configuration()?.session == nil)
    }

    @Test("запрос с сессией: cookie сессии, без заголовка токена; источник — iOS")
    func sessionRequest() throws {
        let configuration = ServerConfiguration(
            baseURL: try #require(URL(string: "https://kapelka.example.ts.net")), token: nil, session: "s-1"
        )
        let capture = Capture(clientId: UUID(), text: "кофе 25к", capturedAt: Date(), timeZoneIdentifier: "Asia/Tashkent")
        let request = try CaptureClient.request(for: capture, to: configuration)
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=s-1")
        #expect(request.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == nil)
        let body = try #require(request.httpBody)
        let json = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(json["source"] as? String == "ios_shortcut")
    }

    @Test("401 с сессией — ждём входа, а не «сервер не принял токен»")
    func sessionEnded() {
        #expect(CaptureClient.outcome(status: 401, retryAfter: nil, body: Data(), bySession: true) == .notConfigured)
        #expect(CaptureClient.outcome(status: 403, retryAfter: nil, body: Data(), bySession: true) == .notConfigured)
        #expect(CaptureClient.outcome(status: 401, retryAfter: nil, body: Data()) == .tokenRefused)
    }
}
