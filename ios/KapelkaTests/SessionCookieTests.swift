import Foundation
import Testing
@testable import Kapelka

/// The two cookies of the sign-in as the server sets them (`authController.ts`, #454).
@Suite("Вход: cookie сервера")
struct SessionCookieTests {
    private static let secret = "q8Zp3vYk1JmN0aBcDeFgHiJkLmNoPqRsTuVwXyZ_-12"

    @Test("значение из одного Set-Cookie")
    func single() {
        let header = "daftar_session=\(Self.secret); Max-Age=2592000; Path=/api; Expires=Fri, 01 Jan 2027 10:00:00 GMT; HttpOnly; SameSite=Lax"
        #expect(SessionCookie.session.value(inHeader: header) == Self.secret)
        #expect(SessionCookie.login.value(inHeader: header) == nil)
    }

    @Test("URLSession склеивает несколько Set-Cookie через запятую — запятая в Expires не мешает")
    func joined() {
        let header = "daftar_session=\(Self.secret); Max-Age=2592000; Path=/api; Expires=Fri, 01 Jan 2027 10:00:00 GMT; "
            + "HttpOnly; SameSite=Lax, daftar_login=; Path=/api/auth; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly"
        #expect(SessionCookie.session.value(inHeader: header) == Self.secret)
        // Cleared: nothing to keep
        #expect(SessionCookie.login.value(inHeader: header) == nil)
    }

    @Test("из ответа сервера; без Set-Cookie — ничего")
    func fromResponse() throws {
        let url = try #require(URL(string: "https://kapelka-pc.example-tailnet.ts.net/api/auth/web-login"))
        let set = try #require(HTTPURLResponse(
            url: url,
            statusCode: 201,
            httpVersion: "HTTP/1.1",
            headerFields: ["Set-Cookie": "daftar_login=\(Self.secret); Path=/api/auth; HttpOnly"]
        ))
        #expect(SessionCookie.login.value(in: set) == Self.secret)
        let none = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [:]))
        #expect(SessionCookie.login.value(in: none) == nil)
    }

    @Test("запрос несёт одну нужную cookie")
    func request() throws {
        var request = URLRequest(url: try #require(URL(string: "https://kapelka-pc.example-tailnet.ts.net/api/settings")))
        request.send(.session, value: Self.secret)
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(Self.secret)")
    }
}
