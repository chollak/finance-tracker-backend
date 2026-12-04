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
        let own = (document.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !own.isEmpty { return limited(own) }
        // A scan: no text of its own, so its pages as pictures
        var pages: [String] = []
        for index in 0..<min(document.pageCount, scannedPages) {
            guard let page = document.page(at: index), let image = picture(of: page) else { continue }
            pages.append(try await recognize(image))
        }
        return try checked(pages.joined(separator: "\n"))
    }

    static func text(ofImage data: Data) async throws(ReceiptReadFailure) -> String {
        guard data.count <= fileLimit,
              let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
        else { throw .unreadable }
        return try checked(try await recognize(image))
    }

    private static func checked(_ text: String) throws(ReceiptReadFailure) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw .noText }
        return limited(trimmed)
    }

    private static func limited(_ text: String) -> String {
        text.utf16.count <= textLimit ? text : String(text.prefix(textLimit))
    }

    /// A page drawn at twice its size: Vision reads small print better so.
    private static func picture(of page: PDFPage) -> CGImage? {
        let bounds = page.bounds(for: .mediaBox)
        let size = CGSize(width: bounds.width * 2, height: bounds.height * 2)
        return page.thumbnail(of: size, for: .mediaBox).cgImage
    }

    /// Vision's accurate recognition, Russian and English, its lines made rows (`ReceiptRows`).
    private static func recognize(_ image: CGImage) async throws(ReceiptReadFailure) -> String {
        let lines: [ReceiptRows.Line]
        do {
            lines = try await Task.detached(priority: .userInitiated) {
                let request = VNRecognizeTextRequest()
                request.recognitionLevel = .accurate
                request.usesLanguageCorrection = false
                let supported = (try? request.supportedRecognitionLanguages()) ?? []
                request.recognitionLanguages = ["ru-RU", "en-US"].filter { supported.contains($0) }
                try VNImageRequestHandler(cgImage: image).perform([request])
                return (request.results ?? []).compactMap { observation -> ReceiptRows.Line? in
                    guard let text = observation.topCandidates(1).first?.string else { return nil }
                    let box = observation.boundingBox
                    return ReceiptRows.Line(text: text, minX: box.minX, midY: box.midY, height: box.height)
                }
            }.value
        } catch {
            throw .unreadable
        }
        return ReceiptRows.text(lines)
    }
}

/// Vision's lines of a picture as rows (#629): a receipt writes a label on the left and its value on the right, and
/// Vision gives them as two lines. Lines whose middles are within half a line's height are one row, read left to right;
/// rows top to bottom. The server then finds «Сумма 8 000 сум» on one row.
enum ReceiptRows {
    /// One recognised line in Vision's normalised coordinates: the origin at the bottom left.
    struct Line: Equatable, Sendable {
        let text: String
        let minX: CGFloat
        let midY: CGFloat
        let height: CGFloat
    }

    static func text(_ lines: [Line]) -> String {
        var rows: [[Line]] = []
        for line in lines.sorted(by: { $0.midY > $1.midY }) {
            if let last = rows.last?.last, abs(last.midY - line.midY) < min(last.height, line.height) / 2 {
                rows[rows.count - 1].append(line)
            } else {
                rows.append([line])
            }
        }
        return rows
            .map { row in row.sorted { $0.minX < $1.minX }.map(\.text).joined(separator: " ") }
            .joined(separator: "\n")
    }
}
