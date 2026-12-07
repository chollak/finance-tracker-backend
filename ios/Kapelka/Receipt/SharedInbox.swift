import Foundation
import os

/// The app's `Documents/Inbox`, where iOS puts a copy of a file shared by «Открыть в Kapelka» (#629): a bank's receipt
/// or a statement, with names and cards. Kapelka keeps no file there — the text, not the file, is what it needs — so a
/// copy goes as soon as it is read or cannot be, and whatever an earlier run left goes at the next launch.
struct SharedInbox: Sendable {
    /// Copies younger than this stay at a launch: iOS puts the file in before it launches the app to open it.
    static let launchGrace: TimeInterval = 10 * 60
    static let app = SharedInbox(
        directory: URL.documentsDirectory.appending(path: "Inbox", directoryHint: .isDirectory),
        firstSeen: .app
    )

    private static let logger = Logger(subsystem: "kapelka", category: "shared-inbox")

    let directory: URL
    /// When a sweep first met a copy whose time of coming in the file system does not know (#647).
    var firstSeen = InboxFirstSeen(defaults: nil)

    /// A copy in this folder — never a file the user picked in «Файлы», which stays where it is.
    func contains(_ url: URL) -> Bool {
        url.isFileURL && Self.path(of: url.deletingLastPathComponent()) == Self.path(of: directory)
    }

    /// Removes the copies among `urls`; other files are not touched.
    func remove(_ urls: [URL]) {
        for url in urls where contains(url) {
            do {
                try FileManager.default.removeItem(at: url)
            } catch CocoaError.fileNoSuchFile {
                continue
            } catch {
                Self.logger.error("Shared copy not removed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    /// At a launch: every copy that came into the folder more than `grace` ago — one shared before a sign-in that never
    /// came, or left by a run that ended while reading it. The time it came in, not its own dates: a copy keeps the
    /// creation and change dates of the file it was copied from, so a week-old PDF opened just now would look old. A
    /// copy whose time of coming in is unknown counts from the launch that first met it (#647): kept at that launch,
    /// gone at a later one after `grace`.
    func sweep(grace: TimeInterval = launchGrace, now: Date = Date(), added: (URL) -> Date? = Self.addedDate) {
        let keys: [URLResourceKey] = [.addedToDirectoryDateKey]
        guard let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: keys)
        else { return }
        let dated = files.map { ($0, added($0)) }
        let seen = firstSeen.note(dated.filter { $0.1 == nil }.map { Self.path(of: $0.0) }, now: now)
        remove(dated.compactMap { file, added in
            guard let since = added ?? seen[Self.path(of: file)] else { return nil }
            return now.timeIntervalSince(since) >= grace ? file : nil
        })
    }

    /// When the file came into its folder, as the file system keeps it.
    static func addedDate(of file: URL) -> Date? {
        try? file.resourceValues(forKeys: [.addedToDirectoryDateKey]).addedToDirectoryDate
    }

    private static func path(of url: URL) -> String {
        var path = url.standardizedFileURL.resolvingSymlinksInPath().path(percentEncoded: false)
        while path.count > 1, path.hasSuffix("/") {
            path.removeLast()
        }
        return path
    }
}

/// When a sweep first met each copy of the Inbox without a time of coming in (#647), by its path. Only the copies still
/// there are kept. `nil` defaults — in memory, for the tests.
final class InboxFirstSeen: @unchecked Sendable {
    static let app = InboxFirstSeen(defaults: .standard)
    private static let key = "sharedInboxFirstSeen"

    private let defaults: UserDefaults?
    private let lock = NSLock()
    private var memory: [String: Date] = [:]

    init(defaults: UserDefaults?) {
        self.defaults = defaults
    }

    /// The first time each of `paths` was met — `now` for one met first now; the paths not among them are forgotten.
    func note(_ paths: [String], now: Date) -> [String: Date] {
        lock.withLock {
            let known = defaults.map { ($0.dictionary(forKey: Self.key) ?? [:]).compactMapValues { $0 as? Date } } ?? memory
            let next = Dictionary(paths.map { ($0, known[$0] ?? now) }) { first, _ in first }
            if let defaults {
                if next.isEmpty {
                    defaults.removeObject(forKey: Self.key)
                } else {
                    defaults.set(next, forKey: Self.key)
                }
            } else {
                memory = next
            }
            return next
        }
    }
}
