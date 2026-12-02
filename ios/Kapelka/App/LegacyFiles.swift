import Foundation
import os

/// Files of older builds the app no longer reads.
enum LegacyFiles {
    private static let logger = Logger(subsystem: "kapelka", category: "legacy-files")

    /// The first page of «Записи» a build before #483 kept next to the queue (FT-219): the copy on the phone
    /// (`LocalStore`) holds the whole history now. It held records, so it goes at every launch until it is gone. Only
    /// this file: the queue next to it stays.
    static let recordsCache = URL.applicationSupportDirectory.appending(path: "Kapelka/records.json")

    static func removeRecordsCache(at url: URL = recordsCache) {
        do {
            try FileManager.default.removeItem(at: url)
        } catch CocoaError.fileNoSuchFile {
            return
        } catch {
            logger.error("Old records page not removed: \(error.localizedDescription, privacy: .public)")
        }
    }
}
