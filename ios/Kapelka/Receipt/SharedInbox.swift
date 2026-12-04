import Foundation
import os

/// The app's `Documents/Inbox`, where iOS puts a copy of a file shared by «Открыть в Kapelka» (#629): a bank's receipt
/// or a statement, with names and cards. Kapelka keeps no file there — the text, not the file, is what it needs — so a
/// copy goes as soon as it is read or cannot be, and whatever an earlier run left goes at the next launch.
struct SharedInbox: Sendable {
    /// Copies younger than this stay at a launch: iOS puts the file in before it launches the app to open it.
    static let launchGrace: TimeInterval = 10 * 60
    static let app = SharedInbox(directory: URL.documentsDirectory.appending(path: "Inbox", directoryHint: .isDirectory))

    private static let logger = Logger(subsystem: "kapelka", category: "shared-inbox")

    let directory: URL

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

    /// At a launch: every copy older than `grace` — one shared before a sign-in that never came, or left by a run that
    /// ended while reading it.
    func sweep(grace: TimeInterval = launchGrace, now: Date = Date()) {
        let keys: [URLResourceKey] = [.contentModificationDateKey, .creationDateKey]
        guard let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: keys)
        else { return }
        let old = files.filter { file in
            let values = try? file.resourceValues(forKeys: Set(keys))
            let date = [values?.creationDate, values?.contentModificationDate].compactMap { $0 }.max() ?? .distantPast
            return now.timeIntervalSince(date) >= grace
        }
        remove(old)
    }

    private static func path(of url: URL) -> String {
        var path = url.standardizedFileURL.resolvingSymlinksInPath().path(percentEncoded: false)
        while path.count > 1, path.hasSuffix("/") {
            path.removeLast()
        }
        return path
    }
}
