import Foundation
import Testing
@testable import Kapelka

/// `X-Request-Id` on every request of the app (#799): 16 hex as the Mini App's; a 5xx keeps the server's id for the
/// card, nothing else does.
@Suite("Номер запроса (#799)")
struct RequestIdTests {
    private static let url = URL(string: "https://kapelka.example-tailnet.ts.net/api/sync")!

    @Test("id — 16 строчных hex, каждый раз новый")
    func make() {
        let id = RequestId.make()
        #expect(id.count == 16)
        #expect(id.allSatisfy { "0123456789abcdef".contains($0) })
        #expect(RequestId.make() != id)
    }

    @Test("запрос уходит со своим X-Request-Id; свой id запроса не меняется")
    func stamps() async throws {
        let inner = FakeTransport([.http(200, body: "{}"), .http(200, body: "{}")])
        let transport = RequestIdTransport(inner: inner, failures: FailedRequests())

        _ = try await transport.data(for: URLRequest(url: Self.url))
        var named = URLRequest(url: Self.url)
        named.setValue("feedfacefeedface", forHTTPHeaderField: RequestId.header)
        _ = try await transport.data(for: named)

        let requests = await inner.requests
        #expect(requests.first?.value(forHTTPHeaderField: RequestId.header)?.count == 16)
        #expect(requests.last?.value(forHTTPHeaderField: RequestId.header) == "feedfacefeedface")
    }

    @Test("5xx — запоминается id ответа сервера, без него — отправленный; 2xx и 4xx — нет")
    func keepsServerErrors() async throws {
        let failures = FailedRequests()
        let inner = FakeTransport([
            .http(200, body: "{}"),
            .http(404, body: #"{"success":false,"error":{"code":"NOT_FOUND","message":"x"}}"#),
        ])
        let transport = RequestIdTransport(inner: inner, failures: failures)
        _ = try await transport.data(for: URLRequest(url: Self.url))
        _ = try await transport.data(for: URLRequest(url: Self.url))
        #expect(failures.latest() == nil)

        let answered = RequestIdTransport(
            inner: FakeTransport([.http(503, body: "{}", headers: ["X-Request-Id": "abcdefabcdefabcd"])]),
            failures: failures
        )
        _ = try await answered.data(for: URLRequest(url: Self.url))
        #expect(failures.latest() == "abcdefabcdefabcd")

        var named = URLRequest(url: Self.url)
        named.setValue("1111222233334444", forHTTPHeaderField: RequestId.header)
        let silent = RequestIdTransport(inner: FakeTransport([.http(500, body: "")]), failures: failures)
        _ = try await silent.data(for: named)
        #expect(failures.latest() == "1111222233334444")
    }

    @Test("старая ошибка (больше 15 минут) не показывается")
    func freshOnly() {
        let failures = FailedRequests()
        let then = Date(timeIntervalSince1970: 1_800_000_000)
        failures.record("0123456789abcdef", at: then)
        #expect(failures.latest(now: then.addingTimeInterval(60)) == "0123456789abcdef")
        #expect(failures.latest(now: then.addingTimeInterval(FailedRequests.freshFor + 1)) == nil)
    }
}
