import Foundation
import Testing
@testable import Kapelka

/// «Скачать все записи» (#787): `GET /api/export` with the session, the CSV kept for «Поделиться»; without a
/// connection — words, not a crash.
@Suite("Скачать все записи (#787)")
struct RecordsExportTests {
    private static let csv = "Дата;Тип;Сумма\n2026-12-07;Расход;25000\n"

    private static func client(
        _ transport: FakeTransport,
        settings: TestSettings = TestSettings(),
        signedOut: @escaping @Sendable (String) async -> Void = { _ in }
    ) -> RecordsExportClient {
        var client = RecordsExportClient(
            configuration: { settings.recordsAccess }, transport: transport, signedOut: signedOut
        )
        client.folder = FileManager.default.temporaryDirectory
            .appending(path: "export-tests-\(UUID().uuidString)", directoryHint: .isDirectory)
        return client
    }

    @Test("GET /api/export с сессией; файл с именем сервера и тем же текстом")
    func downloads() async throws {
        let transport = FakeTransport([.http(200, body: Self.csv, headers: [
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": #"attachment; filename="kapelka-2026-12-07.csv""#,
        ])])
        let client = Self.client(transport)
        defer { try? FileManager.default.removeItem(at: client.folder) }

        let file = try await client.download()

        #expect(file.lastPathComponent == "kapelka-2026-12-07.csv")
        #expect(try String(contentsOf: file, encoding: .utf8) == Self.csv)
        let request = try #require(await transport.requests.first)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path() == "/api/export")
        #expect(request.value(forHTTPHeaderField: "Cookie")?.contains(TestSettings.session) == true)
    }

    @Test("без сети — понятный текст про связь")
    func offline() async throws {
        let client = Self.client(FakeTransport([.failure(.notConnectedToInternet)]))
        await #expect(throws: ExportFailure.later(.offline)) { try await client.download() }
        #expect(ExportFailure.later(.offline).message.contains("Нет связи"))
    }

    @Test("401 — сессия забыта, нужно войти")
    func signedOut() async throws {
        let ended = EndedSessions()
        let client = Self.client(FakeTransport([.http(401, body: #"{"success":false}"#)]), signedOut: { await ended.add($0) })
        await #expect(throws: ExportFailure.signedOut) { try await client.download() }
        #expect(await ended.values == [TestSettings.session])
    }

    @Test("500 и 429 — попробовать позже; без адреса — ничего не уходит")
    func otherFailures() async throws {
        await #expect(throws: ExportFailure.later(.noAnswer)) {
            try await Self.client(FakeTransport([.http(500, body: "{}")])).download()
        }
        await #expect(throws: ExportFailure.later(.busy)) {
            try await Self.client(FakeTransport([.http(429, body: "{}")])).download()
        }
        let transport = FakeTransport()
        await #expect(throws: ExportFailure.notConfigured) {
            try await Self.client(transport, settings: TestSettings(configured: false)).download()
        }
        #expect(await transport.requests.isEmpty)
    }

    @Test("имя файла — только из безопасных знаков, иначе kapelka.csv")
    func fileNames() {
        #expect(RecordsExportClient.fileName(#"attachment; filename="kapelka-2026-12-07.csv""#) == "kapelka-2026-12-07.csv")
        #expect(RecordsExportClient.fileName("attachment; filename=records.csv; size=1") == "records.csv")
        #expect(RecordsExportClient.fileName(#"attachment; filename="../../etc/x.csv""#) == "kapelka.csv")
        #expect(RecordsExportClient.fileName(#"attachment; filename="x.exe""#) == "kapelka.csv")
        #expect(RecordsExportClient.fileName(nil) == "kapelka.csv")
    }
}

/// The sessions the client reported as ended.
private actor EndedSessions {
    private(set) var values: [String] = []

    func add(_ session: String) {
        values.append(session)
    }
}
