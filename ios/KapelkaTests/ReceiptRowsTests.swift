import Foundation
import ImageIO
import Testing
import UIKit
import UniformTypeIdentifiers
@testable import Kapelka

/// A receipt's recognised lines as rows «подпись<TAB>значение» (#629): columns, wrapped values, a tilted photo, a photo
/// stored on its side, the server's limit on the text. Made-up receipts only.
@Suite("Чек банка: ряды текста")
struct ReceiptRowsTests {
    /// A made-up recognised line: `y` is its middle, the origin at the bottom left as Vision has it.
    private func line(_ text: String, x: CGFloat, y: CGFloat, width: CGFloat = 0.2, height: CGFloat = 0.03) -> ReceiptRows.Line {
        ReceiptRows.Line(text: text, box: CGRect(x: x, y: y - height / 2, width: width, height: height))
    }

    /// A made-up receipt: a header, then labels on the left and values on the right, `spacing` line heights apart.
    /// Lengths in the image's pixels over its height; the image `aspect` wide.
    private struct Layout {
        var aspect: CGFloat
        var lineHeight: CGFloat = 0.012
        var spacing: CGFloat = 1.6
        static let rows = [("Терминал", "DEMO SHOP 01"), ("Время создания", "03.12.2026 14:31"), ("Карта", "8600 **** 0455"),
                           ("Сумма", "25 000,00 сум"), ("Комиссия", "0,00 сум"), ("Статус", "Успешно")]
        static let expected = (["Demo Bank"] + rows.map { "\($0.0)\t\($0.1)" }).joined(separator: "\n")

        /// The lines of the receipt photographed `degrees` turned (positive — counter-clockwise), each line's own angle
        /// off by `noise(index)` degrees as Vision's is: the corners turn, the box holds them.
        func lines(degrees: CGFloat, noise: (Int) -> CGFloat = { _ in 0 }) -> [ReceiptRows.Line] {
            let width = aspect
            let char = lineHeight * 0.55
            var upright: [(String, CGRect)] = []
            let top = 0.5 + CGFloat(Self.rows.count) * lineHeight * spacing / 2
            let header = CGFloat(9) * char
            upright.append(("Demo Bank", CGRect(x: (width - header) / 2, y: top + lineHeight * spacing, width: header, height: lineHeight)))
            for (index, row) in Self.rows.enumerated() {
                let y = top - CGFloat(index) * lineHeight * spacing
                let labelWidth = CGFloat(row.0.count) * char
                let valueWidth = CGFloat(row.1.count) * char
                upright.append((row.0, CGRect(x: width * 0.1, y: y, width: labelWidth, height: lineHeight)))
                upright.append((row.1, CGRect(x: width * 0.9 - valueWidth, y: y, width: valueWidth, height: lineHeight)))
            }
            // Vision gives a column first, then the other one
            let ordered = upright.enumerated().sorted { ($0.element.1.minX > width / 2 ? 1 : 0, $0.offset) < ($1.element.1.minX > width / 2 ? 1 : 0, $1.offset) }
            return ordered.enumerated().map { index, item in
                let (text, rect) = item.element
                let center = CGPoint(x: width / 2, y: 0.5)
                let corners = [CGPoint(x: rect.minX, y: rect.minY), CGPoint(x: rect.maxX, y: rect.minY),
                               CGPoint(x: rect.minX, y: rect.maxY), CGPoint(x: rect.maxX, y: rect.maxY)]
                    .map { turn($0, around: center, by: degrees) }
                let middle = CGPoint(x: corners.map(\.x).reduce(0, +) / 4, y: corners.map(\.y).reduce(0, +) / 4)
                let noisy = corners.map { turn($0, around: middle, by: noise(index)) }
                let xs = noisy.map { $0.x / width }, ys = noisy.map(\.y)
                let box = CGRect(x: xs.min()!, y: ys.min()!, width: xs.max()! - xs.min()!, height: ys.max()! - ys.min()!)
                return ReceiptRows.Line(text: text, box: box, corners: noisy.map { CGPoint(x: $0.x / width, y: $0.y) })
            }
        }

        private func turn(_ point: CGPoint, around center: CGPoint, by degrees: CGFloat) -> CGPoint {
            let angle = degrees * .pi / 180
            let dx = point.x - center.x, dy = point.y - center.y
            return CGPoint(x: center.x + dx * cos(angle) - dy * sin(angle), y: center.y + dx * sin(angle) + dy * cos(angle))
        }
    }

    /// Every row of the text holds pieces of one row of the receipt: a value never sits next to another row's label.
    private func noneMispaired(_ text: String) -> Bool {
        text.split(separator: "\n").allSatisfy { row in
            let pieces = row.split(separator: "\t").map(String.init)
            guard pieces.count > 1 else { return true }
            return Layout.rows.contains { [$0.0, $0.1] == pieces }
        }
    }

    @Test("два столбца — подписи, потом значения — становятся рядами «подпись<TAB>значение», сверху вниз")
    func twoColumns() {
        // Vision gives the left column first, then the right one
        let lines = [
            line("ИСПОЛНЕНО", x: 0.3, y: 0.9, width: 0.4, height: 0.05),
            line("Сумма", x: 0.05, y: 0.5),
            line("Комиссия", x: 0.05, y: 0.45),
            line("Итого", x: 0.05, y: 0.4),
            line("8 000 сум", x: 0.6, y: 0.501),
            line("0 сум", x: 0.7, y: 0.449),
            line("8 000 сум", x: 0.6, y: 0.399),
        ]
        #expect(ReceiptRows.text(lines) == "ИСПОЛНЕНО\nСумма\t8 000 сум\nКомиссия\t0 сум\nИтого\t8 000 сум")
    }

    @Test("перенесённое значение — своя строка под рядом подписи, а не в следующем ряду")
    func wrappedValue() {
        let lines = [
            line("Получатель", x: 0.05, y: 0.6),
            line("ООО Очень длинное", x: 0.5, y: 0.6, width: 0.45),
            line("название", x: 0.5, y: 0.565),
            line("Сумма", x: 0.05, y: 0.52),
            line("8 000 сум", x: 0.6, y: 0.52),
        ]
        #expect(ReceiptRows.text(lines) == "Получатель\tООО Очень длинное\nназвание\nСумма\t8 000 сум")
    }

    @Test("один столбец — строка на ряд, без табуляций; две строки друг над другом — никогда не один ряд")
    func singleColumn() {
        let lines = [
            line("Итого", x: 0.1, y: 0.4),
            line("Uzum Bank", x: 0.1, y: 0.6),
            line("Оплата", x: 0.1, y: 0.5),
        ]
        #expect(ReceiptRows.text(lines) == "Uzum Bank\nОплата\nИтого")
        #expect(ReceiptRows.text([]) == "")
        // Overlapping heights, but one over the other: two rows
        let stacked = [line("Получатель", x: 0.1, y: 0.5), line("ООО", x: 0.15, y: 0.49)]
        #expect(ReceiptRows.text(stacked) == "Получатель\nООО")
    }

    @Test("высокий снимок, наклон 3°: подписи и значения в своих рядах; без поправки — значение у чужой подписи")
    func tallTiltedThreeDegrees() {
        let layout = Layout(aspect: 1170.0 / 2532.0)
        for degrees: CGFloat in [3, -3] {
            let lines = layout.lines(degrees: degrees)
            #expect(ReceiptRows.text(lines, aspect: layout.aspect) == Layout.expected)
            #expect(!noneMispaired(ReceiptRows.text(lines, aspect: layout.aspect, straight: true)))
        }
    }

    @Test("широкий снимок, наклон 10°: подписи и значения в своих рядах; без поправки — сдвиг на ряд")
    func wideTiltedTenDegrees() throws {
        let layout = Layout(aspect: 2)
        for degrees: CGFloat in [10, -10] {
            let lines = layout.lines(degrees: degrees)
            #expect(ReceiptRows.text(lines, aspect: layout.aspect) == Layout.expected)
            let tilt = try #require(ReceiptRows.tilt(of: lines, aspect: layout.aspect))
            #expect(abs(tilt - degrees) < 1)
            // Straight, the values fall away from their labels: what the correction is for
            #expect(ReceiptRows.text(lines, aspect: layout.aspect, straight: true) != Layout.expected)
        }
    }

    @Test("угол строк у Vision неточен на несколько градусов — ряды всё равно свои")
    func noisyLineAngles() {
        // Short labels read flat, long values steeper: the lines' own angle is off by up to 3°
        let offsets: [CGFloat] = [-3, 2.5, -2, 3, 0, -1.5, 2, -2.5, 1, -3, 2.5, 0, -2]
        for (aspect, degrees) in [(1170.0 / 2532.0, 3.0), (2.0, 10.0), (1.0, -7.0)] {
            let layout = Layout(aspect: aspect)
            let lines = layout.lines(degrees: degrees) { offsets[$0 % offsets.count] }
            #expect(ReceiptRows.text(lines, aspect: aspect) == Layout.expected, "\(aspect) \(degrees)°")
        }
    }

    @Test("наклон за 15° не выпрямляется: строки по порядку чтения, без пар — чужой пары нет")
    func overMaxTilt() {
        for (aspect, degrees) in [(1170.0 / 2532.0, 25.0), (2.0, -20.0), (1.0, 40.0)] {
            let layout = Layout(aspect: aspect)
            let lines = layout.lines(degrees: degrees)
            #expect(ReceiptRows.tilt(of: lines, aspect: aspect) == nil)
            let text = ReceiptRows.text(lines, aspect: aspect)
            #expect(!text.contains("\t"))
            #expect(text == lines.map(\.text).joined(separator: "\n"))
        }
    }

    /// A straight screenshot whose footer holds two pairs of pieces a bit apart in height — one a little above, one a
    /// little below its neighbour: at 0° each is two rows, at a small turn either way one of them is one row. The search
    /// for the fewest rows finds two equal minima on both sides of 0° — the geometry of a real straight screenshot.
    private func straightWithMergingFooter(degrees: CGFloat = 0) -> (lines: [ReceiptRows.Line], aspect: CGFloat) {
        let layout = Layout(aspect: 1320.0 / 2868.0)
        var lines = layout.lines(degrees: 0)
        let height = layout.lineHeight
        // Pieces far apart across the width, 0.6 of a line height apart vertically: shared 0.4 — two rows at 0°;
        // a turn of 0.75° moves the right piece by about 0.3 of a line height against the left one
        let footer: [(String, CGFloat, CGFloat)] = [("Чек №1", 0.05, 0.25), ("*0455", 0.8, 0.25 - 0.6 * height),
                                                     ("Спасибо", 0.05, 0.2), ("Демо", 0.8, 0.2 + 0.6 * height)]
        lines += footer.map { line($0.0, x: $0.1, y: $0.2, width: 0.15, height: height) }
        guard degrees != 0 else { return (lines, layout.aspect) }
        let center = CGPoint(x: layout.aspect / 2, y: 0.5)
        let angle = degrees * .pi / 180
        let turned = lines.map { line -> ReceiptRows.Line in
            let corners = line.corners.map { point -> CGPoint in
                let dx = point.x * layout.aspect - center.x, dy = point.y - center.y
                return CGPoint(x: (center.x + dx * cos(angle) - dy * sin(angle)) / layout.aspect,
                               y: center.y + dx * sin(angle) + dy * cos(angle))
            }
            let xs = corners.map(\.x), ys = corners.map(\.y)
            let box = CGRect(x: xs.min()!, y: ys.min()!, width: xs.max()! - xs.min()!, height: ys.max()! - ys.min()!)
            return ReceiptRows.Line(text: line.text, box: box, corners: corners)
        }
        return (turned, layout.aspect)
    }

    @Test("ровный скриншот: малый поворот склеивает две строки в один ряд с обеих сторон — всё равно 0° и пары свои")
    func straightScreenshotStaysStraight() throws {
        let (lines, aspect) = straightWithMergingFooter()
        #expect(ReceiptRows.tilt(of: lines, aspect: aspect) == 0)
        let text = ReceiptRows.text(lines, aspect: aspect)
        #expect(text.hasPrefix(Layout.expected + "\n"))
        #expect(text.hasSuffix("Чек №1\n*0455\nДемо\nСпасибо"))
    }

    @Test("наклонённый снимок с двумя равными минимумами: берётся ближний к оценке, табы не теряются")
    func tieTakesTheNearest() throws {
        let (lines, aspect) = straightWithMergingFooter(degrees: 4)
        let tilt = try #require(ReceiptRows.tilt(of: lines, aspect: aspect))
        #expect(abs(tilt - 4) <= ReceiptRows.window)
        // The receipt's pairs hold; the footer's two pieces may be glued at the angle taken — they are no label and value
        let text = ReceiptRows.text(lines, aspect: aspect)
        for row in Layout.rows {
            #expect(text.contains("\(row.0)\t\(row.1)"))
        }
    }

    @Test("длинный текст — тысячи строк — делится на ряды быстро: поиск наклона не квадратичен")
    func manyLinesAreFast() {
        // Tilted 2°: the search runs; each piece's corners rise with the tilt
        let height: CGFloat = 0.0002, aspect: CGFloat = 0.5
        let rise = tan(2 * CGFloat.pi / 180) * aspect
        func tilted(_ text: String, x: CGFloat, y: CGFloat) -> ReceiptRows.Line {
            let width: CGFloat = 0.2
            let corners = [CGPoint(x: x, y: y + rise * x), CGPoint(x: x + width, y: y + rise * (x + width)),
                           CGPoint(x: x, y: y + height + rise * x), CGPoint(x: x + width, y: y + height + rise * (x + width))]
            let ys = corners.map(\.y)
            return ReceiptRows.Line(text: text, box: CGRect(x: x, y: ys.min()!, width: width, height: ys.max()! - ys.min()!),
                                    corners: corners)
        }
        func lines(_ rows: Int) -> [ReceiptRows.Line] {
            (0..<rows).flatMap { index -> [ReceiptRows.Line] in
                let y = 0.9 - CGFloat(index) * height * 1.6
                return [tilted("Подпись \(index)", x: 0.05, y: y), tilted("\(index) сум", x: 0.7, y: y)]
            }
        }
        // The best of three runs: a slow machine slows both sizes alike (#647 — a fixed limit in seconds could flicker)
        func fastest(_ lines: [ReceiptRows.Line]) -> (Duration, String) {
            let clock = ContinuousClock()
            var text = ""
            let best = (0..<3).map { _ in clock.measure { text = ReceiptRows.text(lines, aspect: aspect) } }.min()!
            return (best, text)
        }
        let (small, _) = fastest(lines(500))
        let (large, text) = fastest(lines(2000))
        // Four times the rows: about four times the time when linear, sixteen when quadratic
        #expect(large < small * 9, "500: \(small), 2000: \(large)")
        #expect(text.split(separator: "\n").count == 2000)
        #expect(text.hasPrefix("Подпись 0\t0 сум\nПодпись 1\t1 сум"))
    }

    @Test("угол строк — медиана по длине: одна длинная строка весит больше двух коротких")
    func estimateWeightsLength() {
        func turned(_ text: String, x: CGFloat, width: CGFloat, degrees: CGFloat) -> ReceiptRows.Line {
            let rise = width * tan(degrees * .pi / 180)
            let corners = [CGPoint(x: x, y: 0.5), CGPoint(x: x + width, y: 0.5 + rise),
                           CGPoint(x: x, y: 0.52), CGPoint(x: x + width, y: 0.52 + rise)]
            return ReceiptRows.Line(text: text, box: CGRect(x: x, y: 0.5, width: width, height: 0.02 + rise), corners: corners)
        }
        let lines = [turned("Итого", x: 0.1, width: 0.05, degrees: 0), turned("Банк", x: 0.1, width: 0.05, degrees: 0),
                     turned("ООО Очень длинное название", x: 0.2, width: 0.7, degrees: 5)]
        #expect(abs(ReceiptRows.estimate(of: lines) - 5) < 0.01)
        #expect(ReceiptRows.estimate(of: [line("Итого", x: 0.1, y: 0.5)]) == 0)
    }

    @Test("снимок, повёрнутый по EXIF: Vision читает его стоящим, подпись и значение — одной строкой")
    func exifOrientation() async throws {
        let upright = UIGraphicsImageRenderer(size: CGSize(width: 600, height: 200), format: Self.pixels).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 600, height: 200))
            let font = UIFont.systemFont(ofSize: 32, weight: .medium)
            ("Total" as NSString).draw(at: CGPoint(x: 20, y: 80), withAttributes: [.font: font])
            ("8000 UZS" as NSString).draw(at: CGPoint(x: 380, y: 80), withAttributes: [.font: font])
        }
        let image = try #require(upright.cgImage)
        // Stored as a phone stores an upright photo: on its side, EXIF orientation 6 (`.right`)
        let context = try #require(CGContext(data: nil, width: 200, height: 600, bitsPerComponent: 8, bytesPerRow: 0,
                                             space: CGColorSpaceCreateDeviceRGB(),
                                             bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 200, y: 0)
        context.rotate(by: .pi / 2)
        context.draw(image, in: CGRect(x: 0, y: 0, width: 600, height: 200))
        let stored = try #require(context.makeImage())
        let data = NSMutableData()
        let destination = try #require(CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, stored, [kCGImagePropertyOrientation: 6] as CFDictionary)
        #expect(CGImageDestinationFinalize(destination))

        let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
        #expect(ReceiptReader.orientation(of: source) == .right)
        #expect(ReceiptReader.aspect(of: stored, orientation: .right) == 3)
        #expect(try await ReceiptReader.text(ofImage: data as Data) == "Total\t8000 UZS")
    }

    private static var pixels: UIGraphicsImageRendererFormat {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return format
    }

    @Test("текст режется до 20 000 единиц UTF-16, как считает сервер, и не посреди символа")
    func limitInUTF16() {
        let limit = ReceiptReader.textLimit
        let fits = String(repeating: "a", count: limit - 2) + "😀"
        #expect(ReceiptReader.limited(fits) == fits)
        let over = String(repeating: "a", count: limit - 1) + "😀"
        let cut = ReceiptReader.limited(over)
        #expect(cut.utf16.count == limit - 1)
        #expect(cut == String(repeating: "a", count: limit - 1))
        let emoji = String(repeating: "😀", count: limit)
        #expect(ReceiptReader.limited(emoji).utf16.count == limit)
    }
}
