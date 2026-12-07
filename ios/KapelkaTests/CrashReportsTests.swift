import Foundation
import Testing
@testable import Kapelka

/// #747: crashes and hangs of the app go to the server's error tracker through `POST /api/client-errors`.
@Suite("Падения iOS в трекер ошибок")
struct CrashReportsTests {
    private static func client(_ transport: FakeTransport, session: String? = TestSettings.session) -> ClientErrorClient {
        ClientErrorClient(
            configuration: { RecordsAccess(baseURL: TestSettings.address, session: session, account: nil) },
            transport: transport
        )
    }

    @Test("падение — коды исключения и сигнал в тексте, стек обрезан, платформа ios")
    func crashReport() {
        let facts = DiagnosticFacts(
            kind: .crash,
            exceptionType: 1,
            exceptionCode: 0,
            signal: 11,
            terminationReason: "Namespace SIGNAL, Code 11",
            appVersion: "42",
            callStack: String(repeating: "x", count: DiagnosticFacts.maxStack + 100)
        )
        let report = facts.report
        #expect(report.platform == "ios")
        #expect(report.kind == .error)
        #expect(report.name == "Crash")
        #expect(report.message == "iOS crash: exception 1, code 0, signal 11, Namespace SIGNAL, Code 11")
        #expect(report.stack?.count == DiagnosticFacts.maxStack)
        #expect(report.appVersion == "42")
    }

    @Test("зависание — длительность в тексте; без полей — короткий текст")
    func hangReport() {
        #expect(DiagnosticFacts(kind: .hang, hangSeconds: 2.34, appVersion: nil).report.message == "iOS hang: 2.3 s")
        #expect(DiagnosticFacts(kind: .crash, appVersion: nil).report.message == "iOS crash")
    }

    @Test("отчёт уходит POST на /api/client-errors с cookie сессии")
    func sends() async throws {
        let transport = FakeTransport([.http(201, body: #"{"success":true}"#)])
        let sent = await Self.client(transport).send(DiagnosticFacts(kind: .hang, hangSeconds: 1, appVersion: "7").report)
        #expect(sent)
        let request = try #require(await transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path() == "/api/client-errors")
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(TestSettings.session)")
        let body = try #require(request.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: String] })
        #expect(body["platform"] == "ios")
        #expect(body["kind"] == "error")
        #expect(body["name"] == "Hang")
        #expect(body["appVersion"] == "7")
    }

    @Test("без входа — ничего не уходит; ответ не 2xx или нет связи — не принят")
    func notSent() async {
        let report = DiagnosticFacts(kind: .crash, appVersion: nil).report
        let idle = FakeTransport()
        #expect(await Self.client(idle, session: nil).send(report) == false)
        #expect(await idle.requests.isEmpty)
        #expect(await Self.client(FakeTransport([.http(429)])).send(report) == false)
        #expect(await Self.client(FakeTransport([.failure(.notConnectedToInternet)])).send(report) == false)
    }
}
