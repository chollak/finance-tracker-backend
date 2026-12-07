import Foundation
import os

/// Receipts read on the phone that did not reach the server for want of a connection (#647): their text is kept, so
/// closing «Сверка» loses nothing — the next opening shows them again and sends them. Only the text the phone read, in
/// a file Data Protection locks with the phone; it goes once the server read the receipt, at «Удалить» on its row, at
/// «Выйти» and at «Удалить мои данные». Not the phrases' queue: a receipt needs the review and its answers, which wait
/// for the user.
final class WaitingReceipts: @unchecked Sendable {
    struct Receipt: Codable, Equatable, Sendable {
        let id: UUID
        let name: String
        let text: String
        let savedAt: Date
    }

    static let app = WaitingReceipts(
        file: URL.applicationSupportDirectory.appending(path: "waiting-receipts.json")
    )

    private static let logger = Logger(subsystem: "kapelka", category: "waiting-receipts")

    let file: URL
    private let lock = NSLock()

    init(file: URL) {
        self.file = file
    }

    /// Oldest first.
    func all() -> [Receipt] {
        lock.withLock { load() }
    }

    /// Keeps the receipt; one kept already under its id is replaced.
    func keep(id: UUID, name: String, text: String, at date: Date = Date()) {
        lock.withLock {
            var receipts = load().filter { $0.id != id }
            receipts.append(Receipt(id: id, name: name, text: text, savedAt: date))
            save(receipts)
        }
    }

    func remove(_ id: UUID) {
        lock.withLock {
            let receipts = load()
            guard receipts.contains(where: { $0.id == id }) else { return }
            save(receipts.filter { $0.id != id })
        }
    }

    /// «Выйти»: the receipts belong to the account that read them.
    func removeAll() {
        lock.withLock { save([]) }
    }

    private func load() -> [Receipt] {
        guard let data = try? Data(contentsOf: file) else { return [] }
        return (try? JSONDecoder().decode([Receipt].self, from: data)) ?? []
    }

    private func save(_ receipts: [Receipt]) {
        do {
            if receipts.isEmpty {
                try? FileManager.default.removeItem(at: file)
                return
            }
            try FileManager.default.createDirectory(
                at: file.deletingLastPathComponent(), withIntermediateDirectories: true
            )
            try JSONEncoder().encode(receipts).write(to: file, options: [.atomic, .completeFileProtection])
        } catch {
            Self.logger.error("Waiting receipts not kept: \(error.localizedDescription, privacy: .public)")
        }
    }
}
