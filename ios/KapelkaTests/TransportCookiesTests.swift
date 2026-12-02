import Foundation
import Testing
@testable import Kapelka

/// The sign-in's cookies live in Keychain and each request names its own (#454): URLSession itself keeps none and
/// sends none — not the session of the account before, not a cookie a proxy set (#467).
@Suite("Транспорт: без cookie")
struct TransportCookiesTests {
    @Test("у общего транспорта нет хранилища cookie, и сам он их не ставит и не принимает")
    func noCookies() {
        let configuration = URLSessionTransport.shared.session.configuration
        #expect(configuration.httpCookieStorage == nil)
        #expect(configuration.httpShouldSetCookies == false)
        #expect(configuration.httpCookieAcceptPolicy == .never)
    }
}
