import Foundation
import os

/// Why «Скачать все записи» did not give a file (#787). Nothing is queued: the file is the server's, read now.
enum ExportFailure: Error, Equatable, Sendable {
    case notConfigured
    /// No session, or the server ended it: sign in through the bot again (#454).
    case signedOut
    /// No answer to go by: no network, the server down, 5xx, 429.
    case later(QueueWait)
    /// Any other 4xx, or the phone could not keep the file.
    case refused

    var message: String {
        switch self {
        case .notConfigured: "Укажите адрес сервера в настройках Kapelka"
        case .signedOut: "Нужно войти через Telegram — во вкладке «Записи»"
        case .later(.offline): "Нет связи с сервером. Файл собирает сервер — попробуйте, когда появится сеть"
        case .later(.busy): "Сервер просит подождать — попробуйте через минуту"
        case .later: "Сервер не ответил — попробуйте ещё раз"
        case .refused: "Не получилось скачать записи — попробуйте ещё раз"
        }
    }
}

/// `GET /api/export` (FT-126) with the session of the sign-in through the bot (#454): the CSV of all the records the
/// Mini App downloads, kept in a temporary folder for the system's «Поделиться». Logs carry the status only — never the
/// file or its count (#269).
struct RecordsExportClient: Sendable {
    /// The server builds the whole history: longer than a read of one page.
    static let timeout: TimeInterval = 60
    /// When the answer names no file.
    static let fallbackName = "kapelka.csv"

    private static let logger = Logger(subsystem: "kapelka", category: "export")

    let configuration: @Sendable () -> RecordsAccess?
    let transport: any HTTPTransport
    /// The server ended the session the request went with: forgotten if it is still the one on the phone (#467).
    var signedOut: @Sendable (_ session: String) async -> Void = { _ in }
    /// Where the file goes; the one before is replaced.
    var folder: URL = FileManager.default.temporaryDirectory.appending(path: "export", directoryHint: .isDirectory)

    /// The file of all the records, on the phone, ready to share.
    func download() async throws(ExportFailure) -> URL {
        guard let configuration = configuration() else { throw .notConfigured }
        guard let session = configuration.session else { throw .signedOut }
        var request = URLRequest(url: configuration.baseURL.appending(path: "api/export"))
        request.httpMethod = "GET"
        request.timeoutInterval = Self.timeout
        request.setValue("text/csv, application/json", forHTTPHeaderField: "Accept")
        request.send(.session, value: session)
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await transport.data(for: request)
        } catch {
            Self.logger.info("Export: no answer")
            throw .later(QueueWait.of(error))
        }
        guard let http = response as? HTTPURLResponse else { throw .later(.noAnswer) }
        Self.logger.info("Export: HTTP \(http.statusCode, privacy: .public)")
        switch http.statusCode {
        case 200..<300: break
        case 401:
            await signedOut(session)
            throw .signedOut
        case 403: throw .signedOut
        case 429: throw .later(.busy)
        case 404, 408, 500...: throw .later(.noAnswer)
        default: throw .refused
        }
        let name = Self.fileName(http.value(forHTTPHeaderField: "Content-Disposition"))
        do {
            let manager = FileManager.default
            try? manager.removeItem(at: folder)
            try manager.createDirectory(at: folder, withIntermediateDirectories: true)
            let file = folder.appending(path: name)
            try data.write(to: file, options: [.atomic, .completeFileProtection])
            return file
        } catch {
            Self.logger.error("Export: the file was not kept")
            throw .refused
        }
    }

    /// `attachment; filename="kapelka-2026-12-07.csv"` → its name; only letters, digits, `-`, `_` and `.` — nothing of
    /// a path. No name, or not a `.csv` — `fallbackName`.
    static func fileName(_ disposition: String?) -> String {
        guard let disposition, let range = disposition.range(of: "filename=") else { return fallbackName }
        let raw = disposition[range.upperBound...]
            .prefix { $0 != ";" }
            .trimmingCharacters(in: CharacterSet(charactersIn: "\" "))
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_."))
        let clean = String(raw.unicodeScalars.filter { allowed.contains($0) }.map(Character.init))
        guard clean.lowercased().hasSuffix(".csv"), !clean.hasPrefix("."), clean.count > 4 else { return fallbackName }
        return clean
    }
}
