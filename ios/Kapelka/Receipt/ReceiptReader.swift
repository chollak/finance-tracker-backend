import CoreGraphics
import Foundation
import ImageIO
import PDFKit
import UIKit
import UniformTypeIdentifiers
import Vision

/// Why the phone could not get the text of a receipt (#629).
enum ReceiptReadFailure: Error, Equatable, Sendable {
    /// Not a PDF or a picture, or one the system does not open.
    case unreadable
    /// Opened, but no text in it — a blank page, a photo of something else.
    case noText
    /// Over `ReceiptReader.fileLimit`: not a receipt.
    case tooLarge

    var message: String {
        switch self {
        case .unreadable: "Не открыл файл на телефоне"
        case .noText: "Не нашёл текста — поделитесь чеком PDF или снимком почётче"
        case .tooLarge: "Файл больше 20 МБ — это не чек"
        }
    }
}

/// The text of a bank's receipt, read on the phone (#629): a PDF's own text by PDFKit, a picture's by Vision — and a PDF
/// without text (a scan) by Vision over its pages. Nothing leaves the phone here: the server gets only the text
/// (`POST /api/statements/receipt`), never the file with its names and cards.
enum ReceiptReader {
    /// A receipt is a page; a long screenshot is a few MB.
    static let fileLimit = 20 * 1024 * 1024
    /// The server's limit on the text (`RECEIPT_TEXT_MAX_LENGTH`).
    static let textLimit = 20000
    /// Pages of a scanned PDF read by Vision: a receipt has one or two.
    static let scannedPages = 3

    /// A PDF or a picture: a receipt, not a statement's xlsx.
    static func isReceipt(_ url: URL) -> Bool {
        guard let type = UTType(filenameExtension: url.pathExtension.lowercased()) else { return false }
        return type.conforms(to: .pdf) || type.conforms(to: .image)
    }

    /// The text of the file at `url`: PDF or picture by its extension.
    static func text(of url: URL) async throws(ReceiptReadFailure) -> String {
        let data: Data
        do {
            let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
            guard size <= fileLimit else { throw ReceiptReadFailure.tooLarge }
            data = try Data(contentsOf: url)
        } catch let failure as ReceiptReadFailure {
            throw failure
        } catch {
            throw .unreadable
        }
        let type = UTType(filenameExtension: url.pathExtension.lowercased())
        return type?.conforms(to: .pdf) == true ? try await text(ofPDF: data) : try await text(ofImage: data)
    }

    static func text(ofPDF data: Data) async throws(ReceiptReadFailure) -> String {
        guard let document = PDFDocument(data: data) else { throw .unreadable }
        let own = rows(of: document).trimmingCharacters(in: .whitespacesAndNewlines)
        if !own.isEmpty { return limited(own) }
        // A scan: no text of its own, so its pages as pictures
        var pages: [String] = []
        for index in 0..<min(document.pageCount, scannedPages) {
            guard let page = document.page(at: index), let image = picture(of: page) else { continue }
            pages.append(try await recognize(image, orientation: .up))
        }
        return try checked(pages.joined(separator: "\n"))
    }

    static func text(ofImage data: Data) async throws(ReceiptReadFailure) -> String {
        guard data.count <= fileLimit,
              let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
        else { throw .unreadable }
        return try checked(try await recognize(image, orientation: orientation(of: source)))
    }

    /// How the picture is turned for showing (EXIF): a photo taken upright is stored on its side and says so — Vision is
    /// told, or it reads the receipt sideways.
    static func orientation(of source: CGImageSource) -> CGImagePropertyOrientation {
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        let raw = (properties?[kCGImagePropertyOrientation] as? NSNumber)?.uint32Value ?? 1
        return CGImagePropertyOrientation(rawValue: raw) ?? .up
    }

    /// The width over the height of the picture as shown: a picture stored on its side swaps them.
    static func aspect(of image: CGImage, orientation: CGImagePropertyOrientation) -> CGFloat {
        guard image.width > 0, image.height > 0 else { return 1 }
        let width = CGFloat(image.width), height = CGFloat(image.height)
        switch orientation {
        case .left, .right, .leftMirrored, .rightMirrored: return height / width
        default: return width / height
        }
    }

    private static func checked(_ text: String) throws(ReceiptReadFailure) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw .noText }
        return limited(trimmed)
    }

    /// At most `textLimit` UTF-16 units — what the server counts (`text.length`) — cut between characters, never inside
    /// one: a character of two units (an emoji) goes whole or not at all.
    static func limited(_ text: String) -> String {
        guard text.utf16.count > textLimit else { return text }
        var units = 0
        var end = text.startIndex
        for character in text {
            let size = character.utf16.count
            guard units + size <= textLimit else { break }
            units += size
            end = text.index(after: end)
        }
        return String(text[..<end])
    }

    /// A PDF's own text as rows: PDFKit's `string` gives it in the order it was drawn — often every label, then every
    /// value — so its lines go through `ReceiptRows` like Vision's, pages one after another.
    private static func rows(of document: PDFDocument) -> String {
        (0..<document.pageCount).compactMap { index -> String? in
            guard let page = document.page(at: index) else { return nil }
            let bounds = page.bounds(for: .mediaBox)
            guard bounds.width > 0, bounds.height > 0 else { return nil }
            let lines = (page.selection(for: bounds)?.selectionsByLine() ?? []).compactMap { selection -> ReceiptRows.Line? in
                guard let text = selection.string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty
                else { return nil }
                let box = selection.bounds(for: page)
                let normalised = CGRect(
                    x: (box.minX - bounds.minX) / bounds.width, y: (box.minY - bounds.minY) / bounds.height,
                    width: box.width / bounds.width, height: box.height / bounds.height)
                return ReceiptRows.Line(text: text, box: normalised)
            }
            let text = ReceiptRows.text(lines, aspect: bounds.width / bounds.height, straight: true)
            return text.isEmpty ? nil : text
        }.joined(separator: "\n")
    }

    /// A page drawn at twice its size: Vision reads small print better so.
    private static func picture(of page: PDFPage) -> CGImage? {
        let bounds = page.bounds(for: .mediaBox)
        let size = CGSize(width: bounds.width * 2, height: bounds.height * 2)
        return page.thumbnail(of: size, for: .mediaBox).cgImage
    }

    /// Vision's accurate recognition, Russian and English, its lines made rows (`ReceiptRows`) in the picture as shown.
    private static func recognize(_ image: CGImage, orientation: CGImagePropertyOrientation) async throws(ReceiptReadFailure)
        -> String {
        let lines: [ReceiptRows.Line]
        do {
            lines = try await Task.detached(priority: .userInitiated) {
                let request = VNRecognizeTextRequest()
                request.recognitionLevel = .accurate
                request.usesLanguageCorrection = false
                let supported = (try? request.supportedRecognitionLanguages()) ?? []
                request.recognitionLanguages = ["ru-RU", "en-US"].filter { supported.contains($0) }
                try VNImageRequestHandler(cgImage: image, orientation: orientation).perform([request])
                return (request.results ?? []).compactMap { observation -> ReceiptRows.Line? in
                    guard let text = observation.topCandidates(1).first?.string else { return nil }
                    let corners = [observation.bottomLeft, observation.bottomRight, observation.topLeft, observation.topRight]
                    return ReceiptRows.Line(text: text, box: observation.boundingBox, corners: corners)
                }
            }.value
        } catch {
            throw .unreadable
        }
        return ReceiptRows.text(lines, aspect: aspect(of: image, orientation: orientation))
    }
}
