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

    /// At a launch: every copy that came into the folder more than `grace` ago — one shared before a sign-in that never
    /// came, or left by a run that ended while reading it. The time it came in, not its own dates: a copy keeps the
    /// creation and change dates of the file it was copied from, so a week-old PDF opened just now would look old. A
    /// copy whose time of coming in is unknown stays.
    func sweep(grace: TimeInterval = launchGrace, now: Date = Date(), added: (URL) -> Date? = Self.addedDate) {
        let keys: [URLResourceKey] = [.addedToDirectoryDateKey]
        guard let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: keys)
        else { return }
        remove(files.filter { file in added(file).map { now.timeIntervalSince($0) >= grace } ?? false })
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
