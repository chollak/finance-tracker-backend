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
            let text = ReceiptRows.text(lines)
            return text.isEmpty ? nil : text
        }.joined(separator: "\n")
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
                    let run = observation.bottomRight.x - observation.bottomLeft.x
                    let slope = run > 0 ? (observation.bottomRight.y - observation.bottomLeft.y) / run : 0
                    return ReceiptRows.Line(text: text, box: observation.boundingBox, slope: slope)
                }
            }.value
        } catch {
            throw .unreadable
        }
        return ReceiptRows.text(lines)
    }
}

/// Vision's lines of a picture as rows (#629). A receipt writes a label on the left and its value on the right; Vision
/// gives them as separate lines and in columns — every label first, then every value — so the server could not pair
/// them. Here lines whose vertical extents overlap by at least half of the lower line are one row, its pieces left to
/// right joined by a tab; rows top to bottom, one per line of the text. A slightly tilted photo is straightened first
/// by the lines' own median slope, so a value at the far right still meets its label.
enum ReceiptRows {
    /// One recognised line in Vision's normalised coordinates: the origin at the bottom left. `slope` is the rise of
    /// its baseline over its run in the same coordinates (0 for a straight photo).
    struct Line: Equatable, Sendable {
        let text: String
        let box: CGRect
        var slope: CGFloat = 0
    }

    /// The separator of a row's pieces: the server splits a row on it into label and value.
    static let separator = "\t"
    /// How much of the lower line two lines must share vertically to be one row.
    static let overlap: CGFloat = 0.5
    /// A slope over this is not a tilted photo but a rotated or odd line: it is not used.
    static let maxSlope: CGFloat = 0.2

    static func text(_ lines: [Line]) -> String {
        rows(lines)
            .map { row in row.sorted { $0.box.minX < $1.box.minX }.map(\.text).joined(separator: separator) }
            .joined(separator: "\n")
    }

    /// The lines grouped into rows, top to bottom.
    static func rows(_ lines: [Line]) -> [[Line]] {
        let slope = tilt(of: lines)
        let bands = lines.map { Band(line: $0, slope: slope) }
        var rows: [Row] = []
        for band in bands.sorted(by: { $0.mid > $1.mid }) {
            let best = rows.indices
                .map { (index: $0, share: rows[$0].share(with: band)) }
                .max { $0.share < $1.share }
            if let best, best.share >= overlap {
                rows[best.index] = rows[best.index].adding(band)
            } else {
                rows.append(Row(bands: [band]))
            }
        }
        return rows.sorted { $0.mid > $1.mid }.map { $0.bands.map(\.line) }
    }

    /// The median slope of the lines wide enough to have one: a tilted photo tilts every line alike.
    static func tilt(of lines: [Line]) -> CGFloat {
        let slopes = lines.filter { $0.box.width > $0.box.height * 2 && abs($0.slope) <= maxSlope }.map(\.slope).sorted()
        guard !slopes.isEmpty else { return 0 }
        let middle = slopes.count / 2
        return slopes.count.isMultiple(of: 2) ? (slopes[middle - 1] + slopes[middle]) / 2 : slopes[middle]
    }

    /// A line's vertical extent with the tilt taken out: as if the photo were straight.
    private struct Band {
        let line: Line
        let low: CGFloat
        let high: CGFloat

        init(line: Line, slope: CGFloat) {
            self.line = line
            let shift = slope * line.box.midX
            low = line.box.minY - shift
            high = line.box.maxY - shift
        }

        var mid: CGFloat { (low + high) / 2 }
        var height: CGFloat { high - low }
    }

    /// A row: its extent is the mean of its lines', so a wrapped value under it does not stretch it downwards.
    private struct Row {
        let bands: [Band]

        var low: CGFloat { bands.map(\.low).reduce(0, +) / CGFloat(bands.count) }
        var high: CGFloat { bands.map(\.high).reduce(0, +) / CGFloat(bands.count) }
        var mid: CGFloat { (low + high) / 2 }

        /// The shared extent over the lower of the two heights: 1 — one inside the other, 0 — apart.
        func share(with band: Band) -> CGFloat {
            let shared = min(high, band.high) - max(low, band.low)
            let lower = min(high - low, band.height)
            guard shared > 0, lower > 0 else { return 0 }
            return shared / lower
        }

        func adding(_ band: Band) -> Row { Row(bands: bands + [band]) }
    }
}
