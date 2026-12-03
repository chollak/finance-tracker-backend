import Foundation
import os

/// Everything the queue keeps between launches.
struct QueueState: Codable, Equatable, Sendable {
    /// Oldest first: pending ones go out in this order.
    var captures: [Capture] = []
    /// The server refused the token (401, 403): nothing goes out until the settings change.
    var tokenRefused = false
    /// After 429: no attempt before this moment (`Retry-After`).
    var notBefore: Date?
    /// Why the last attempt ended «позже» (FT-252), a request cut short too (FT-256); `nil` once the server answers.
    var wait: QueueWait?
    /// The record whose request is out now: shown as «Отправляю» and not deleted. Not kept on disk.
    var sendingId: UUID?
    /// The edits, deletions and «Вернуть» of the copy, oldest first (#481): they go with the session.
    var operations: [RecordOperation] = []
    /// What became of the operations the server did not do as asked: conflicts and refusals, for the history (#483).
    var notes: [OperationNote] = []
    /// The operation whose request is out now: nothing merges into it. Not kept on disk.
    var sendingOperationId: UUID?

    private enum CodingKeys: String, CodingKey {
        case captures
        case tokenRefused
        case notBefore
        case wait
        case operations
        case notes
    }

    init() {}

    // A missing key takes its default rather than failing the file: a file that does not decode is moved aside by
    // `load`, and the queue on the screen goes empty with every record in it
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        // One at a time (#610): a record that does not decode takes only itself off, with a line in the log. A list
        // that is not a list still fails the file, so `load` moves it aside rather than the next save writing over it
        captures = try container.decodeIfPresent(LossyList<Capture>.self, forKey: .captures)?.elements ?? []
        tokenRefused = try container.decodeIfPresent(Bool.self, forKey: .tokenRefused) ?? false
        notBefore = try container.decodeIfPresent(Date.self, forKey: .notBefore)
        // A reason this build does not know is no reason, not a broken file
        wait = try? container.decodeIfPresent(QueueWait.self, forKey: .wait)
        // One at a time, as a phrase's records: one a newer build wrote takes only itself off, with a line in the log
        operations = container.lenientList(RecordOperation.self, forKey: .operations)
        notes = container.lenientList(OperationNote.self, forKey: .notes)
    }
}

enum QueueError: Error, Equatable, LocalizedError {
    /// The queue file cannot be opened yet (before the first unlock after a restart).
    case unavailable

    var errorDescription: String? {
        "очередь на телефоне пока закрыта — разблокируйте телефон и попробуйте ещё раз"
    }
}

/// The queue on disk: one JSON file, replaced atomically on every change, readable after the first unlock — so the
/// background refresh can send while the phone is locked.
struct CaptureFileStore: Sendable {
    private static let logger = Logger(subsystem: "kapelka", category: "queue-file")

    /// Readable after the first unlock: the background refresh and the Wallet automation run on a locked phone. The
    /// journal of commands writes with it too (#241).
    static let protection: Data.WritingOptions = .completeFileProtectionUntilFirstUserAuthentication

    let fileURL: URL

    /// `Application Support/Kapelka/captures.json`: kept across app updates and reinstalls over the old build. The
    /// one place: a second file somewhere else would hide its records from the next launch.
    static let inApplicationSupport = CaptureFileStore(
        fileURL: URL.applicationSupportDirectory.appending(path: "Kapelka/captures.json")
    )

    /// No file yet — an empty queue. A file that does not decode is moved aside, not overwritten: whatever is in it
    /// can still be recovered by hand. A file that cannot be opened — before the first unlock after a restart — throws:
    /// it is not empty, and the queue must not write over it.
    func load() throws -> QueueState {
        let data: Data
        do {
            data = try Data(contentsOf: fileURL)
        } catch CocoaError.fileReadNoSuchFile {
            return QueueState()
        }
        do {
            return try JSONDecoder().decode(QueueState.self, from: data)
        } catch {
            setAside()
            return QueueState()
        }
    }

    /// Makes the folder on the first save; if that fails the record is refused, never written elsewhere.
    func save(_ state: QueueState) throws {
        try FileManager.default.createDirectory(
            at: fileURL.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        try encoder.encode(state).write(to: fileURL, options: [.atomic, Self.protection])
    }

    private func setAside() {
        let stamp = Int(Date().timeIntervalSince1970)
        let aside = fileURL.deletingLastPathComponent().appending(path: "captures.unreadable-\(stamp).json")
        do {
            try FileManager.default.moveItem(at: fileURL, to: aside)
            Self.logger.error("Queue file unreadable, moved to \(aside.lastPathComponent, privacy: .public)")
        } catch {
            Self.logger.error("Queue file unreadable and not moved: \(error.localizedDescription, privacy: .public)")
        }
    }
}
