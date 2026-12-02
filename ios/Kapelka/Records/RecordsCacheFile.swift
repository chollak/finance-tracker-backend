import Foundation
import os

/// The first page as the server last gave it, and when: the list without a network — «Нет связи · обновлено в 14:32».
struct RecordsSnapshot: Codable, Equatable, Sendable {
    /// The server it came from: a page of another address is not shown.
    let address: String
    /// Whose it is — the Telegram id of the session (#467): a page of another account is not shown. A file written
    /// before #467 has none and is not shown either.
    let account: String?
    let page: RecordsPage
    let updatedAt: Date
}

/// `Application Support/Kapelka/records.json`, next to the queue. Only a copy of what the server has: a file that
/// does not read is simply not there, and the next answer writes it anew. Edits never wait in it (decision
/// 2026-10-31). Readable after the first unlock, like the queue.
struct RecordsCacheFile: Sendable {
    private static let logger = Logger(subsystem: "kapelka", category: "records-cache")

    /// The queue's, as the journal's (#284): one protection for the three files of the app.
    static let protection = CaptureFileStore.protection

    let fileURL: URL

    static let inApplicationSupport = RecordsCacheFile(
        fileURL: URL.applicationSupportDirectory.appending(path: "Kapelka/records.json")
    )

    func load() -> RecordsSnapshot? {
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        return try? JSONDecoder().decode(RecordsSnapshot.self, from: data)
    }

    /// «Выйти» and a session that ended (#465): the copy goes with the session. Only this file — the queue next to it
    /// stays. No file is no error.
    func delete() {
        do {
            try FileManager.default.removeItem(at: fileURL)
        } catch CocoaError.fileNoSuchFile {
            return
        } catch {
            Self.logger.error("Records copy not deleted: \(error.localizedDescription, privacy: .public)")
        }
    }

    func save(_ snapshot: RecordsSnapshot) throws {
        try FileManager.default.createDirectory(
            at: fileURL.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        try encoder.encode(snapshot).write(to: fileURL, options: [.atomic, Self.protection])
    }
}
