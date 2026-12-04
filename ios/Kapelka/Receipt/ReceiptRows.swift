import CoreGraphics
import Foundation
import os

/// Recognised lines of a receipt as rows (#629). A receipt writes a label on the left and its value on the right; Vision
/// and PDFKit give them as separate lines and in columns — every label first, then every value — so the server could not
/// pair them. Here lines whose vertical extents overlap by at least half of the smaller height are one row, its pieces
/// left to right joined by a tab; rows top to bottom, one per line of the text.
///
/// A tilted photo is straightened first, in two steps. Vision turns each line's corners with the photo, and the
/// lines' angle weighted by their length (`estimate`) is within a few degrees of the photo's — not closer: a short
/// line's angle is off by several degrees. So within `window` of it the tilt is the angle at which the lines make the
/// fewest rows: there every value sits next to its label. An angle off by one row's spacing pairs each label with the
/// next row's value and leaves the first and the last alone — one row more, so it loses. Lines whose own angle is under
/// `straightBelow` are straight with no search: at a small turn either way two pieces of different rows can glue
/// together and make fewer rows than the right angle. When two separate ranges of angles make equally few rows, the
/// one nearest the lines' own angle wins. Only when that angle is over `maxTilt` the tilt cannot be told: the lines go
/// one per row in the order read, without tabs — the server then finds no pairs and says so, rather than taking a
/// neighbour's value.
enum ReceiptRows {
    /// One recognised line in normalised coordinates of the upright image: the origin at the bottom left. `corners` —
    /// the four corners of its text as Vision gives them, turned with the line on a tilted photo; `box` holds them all.
    struct Line: Equatable, Sendable {
        let text: String
        let box: CGRect
        let corners: [CGPoint]

        init(text: String, box: CGRect, corners: [CGPoint]? = nil) {
            self.text = text
            self.box = box
            self.corners = corners ?? [
                CGPoint(x: box.minX, y: box.minY), CGPoint(x: box.maxX, y: box.minY),
                CGPoint(x: box.minX, y: box.maxY), CGPoint(x: box.maxX, y: box.maxY),
            ]
        }
    }

    /// The separator of a row's pieces: the server splits a row on it into label and value.
    static let separator = "\t"
    /// How much of the smaller height two lines must share vertically to be one row.
    static let overlap: CGFloat = 0.5
    /// The largest tilt straightened, in degrees: a photo held by hand; beyond it a receipt is turned, not tilted.
    static let maxTilt: CGFloat = 15
    /// How far from the lines' own angle the tilt is looked for, in degrees: Vision's estimate is off by up to about 3°
    /// on a receipt's short lines; a wider range would let a header line meet a label a few rows off.
    static let window: CGFloat = 3
    /// The step of the angles tried, in degrees: well under the range one row's pairs hold together (about ±1° on a
    /// phone's screenshot or photo).
    static let tiltStep: CGFloat = 0.25
    /// Lines whose own angle is under this, in degrees, are taken as straight: a screenshot, or a photo too close to
    /// level for the search to tell better.
    static let straightBelow: CGFloat = 1
    /// How many of the rows above a line it is tried against: rows are made top to bottom, so a line meets only the
    /// last few — the search stays linear in the lines on a long statement's screenshot.
    static let nearRows = 16

    private static let logger = Logger(subsystem: "kapelka", category: "receipt-rows")

    /// The text of the lines as rows. `aspect` is the image's width over its height: a slope in the normalised
    /// coordinates is a different angle on a tall receipt and on a wide one. `straight` — a PDF's own text, never tilted:
    /// no tilt is looked for.
    static func text(_ lines: [Line], aspect: CGFloat = 1, straight: Bool = false) -> String {
        guard let rows = rows(lines, aspect: aspect, straight: straight) else {
            return lines.map(\.text).joined(separator: "\n")
        }
        return rows
            .map { row in row.sorted { $0.box.minX < $1.box.minX }.map(\.text).joined(separator: separator) }
            .joined(separator: "\n")
    }

    /// The lines grouped into rows, top to bottom; `nil` — the tilt cannot be told.
    static func rows(_ lines: [Line], aspect: CGFloat = 1, straight: Bool = false) -> [[Line]]? {
        guard let tilt = straight ? 0 : tilt(of: lines, aspect: aspect) else { return nil }
        return grouped(lines, tilt: tilt, aspect: aspect).map { $0.bands.map(\.line) }
    }

    /// The tilt of the photo in degrees (positive — rising to the right), `nil` when it cannot be told.
    static func tilt(of lines: [Line], aspect: CGFloat = 1) -> CGFloat? {
        guard !lines.isEmpty else { return 0 }
        let estimate = estimate(of: lines, aspect: aspect)
        // A straight screenshot: no search — a small turn either way can glue two pieces of different rows into one and
        // make fewer rows than 0° does
        guard abs(estimate) >= straightBelow else { return 0 }
        guard abs(estimate) <= maxTilt else {
            logger.info("Tilt not straightened: the lines' angle is over \(Int(maxTilt), privacy: .public)°")
            return nil
        }
        let steps = Int((window / tiltStep).rounded())
        let center = (estimate / tiltStep).rounded()
        let angles = (-steps...steps).map { (center + CGFloat($0)) * tiltStep }
        let counts = angles.map { grouped(lines, tilt: $0, aspect: aspect).count }
        guard let fewest = counts.min() else { return 0 }
        // The runs of neighbouring angles that make the fewest rows
        var runs: [ClosedRange<Int>] = []
        for index in counts.indices where counts[index] == fewest {
            if let last = runs.last, last.upperBound == index - 1 {
                runs[runs.count - 1] = last.lowerBound...index
            } else {
                runs.append(index...index)
            }
        }
        // Of equally few rows on two sides, the run nearest the lines' own angle
        let distance = { (run: ClosedRange<Int>) in
            run.map { abs(angles[$0] - estimate) }.min() ?? .greatestFiniteMagnitude
        }
        guard let run = runs.min(by: { distance($0) < distance($1) }) else { return 0 }
        if runs.count > 1 {
            logger.info("Tilt search tie: \(runs.count, privacy: .public) runs, took the one nearest the lines' angle")
        }
        return (angles[run.lowerBound] + angles[run.upperBound]) / 2
    }

    /// The lines' own angle in degrees, in the image's pixels: the median of their baselines and tops, each weighted by
    /// its length — a long line's corners give its angle more exactly.
    static func estimate(of lines: [Line], aspect: CGFloat = 1) -> CGFloat {
        let angles = lines.compactMap { line -> (angle: CGFloat, length: CGFloat)? in
            guard line.corners.count == 4 else { return nil }
            let c = line.corners
            let dx = (c[1].x - c[0].x + c[3].x - c[2].x) * aspect
            let dy = c[1].y - c[0].y + c[3].y - c[2].y
            let length = (dx * dx + dy * dy).squareRoot()
            guard length > 0 else { return nil }
            return (atan2(dy, dx) * 180 / .pi, length)
        }.sorted { $0.angle < $1.angle }
        let half = angles.map(\.length).reduce(0, +) / 2
        var sum: CGFloat = 0
        for item in angles {
            sum += item.length
            if sum >= half { return item.angle }
        }
        return 0
    }

    /// The lines as rows with `tilt` degrees taken out, top to bottom.
    private static func grouped(_ lines: [Line], tilt: CGFloat, aspect: CGFloat) -> [Row] {
        // A rise of tan(tilt) pixels per pixel to the right is tan(tilt) · aspect in normalised heights per width
        let slope = tan(tilt * .pi / 180) * aspect
        var rows: [Row] = []
        for band in lines.map({ Band(line: $0, slope: slope) }).sorted(by: { $0.mid > $1.mid }) {
            let best = rows.indices.suffix(nearRows)
                .filter { !rows[$0].covers(band) }
                .map { (index: $0, share: rows[$0].share(with: band)) }
                .max { $0.share < $1.share }
            if let best, best.share >= overlap {
                rows[best.index].add(band)
            } else {
                rows.append(Row(band))
            }
        }
        return rows.sorted { $0.mid > $1.mid }
    }

    /// A line's vertical extent with the tilt taken out: as if the photo were straight. Taken from its corners, not its
    /// box: the box of a long tilted line is taller than its text.
    private struct Band {
        let line: Line
        let low: CGFloat
        let high: CGFloat

        init(line: Line, slope: CGFloat) {
            self.line = line
            let heights = line.corners.map { $0.y - slope * $0.x }
            low = heights.min() ?? line.box.minY
            high = heights.max() ?? line.box.maxY
        }

        var mid: CGFloat { (low + high) / 2 }
        var height: CGFloat { high - low }
    }

    /// A row: its extent is the mean of its lines', so a wrapped value under it does not stretch it downwards. The sums
    /// are kept, not counted again for every line tried against the row.
    private struct Row {
        private(set) var bands: [Band]
        private var lows: CGFloat
        private var highs: CGFloat

        init(_ band: Band) {
            bands = [band]
            lows = band.low
            highs = band.high
        }

        var low: CGFloat { lows / CGFloat(bands.count) }
        var high: CGFloat { highs / CGFloat(bands.count) }
        var mid: CGFloat { (low + high) / 2 }

        /// The shared extent over the smaller of the two heights: 1 — one inside the other, 0 — apart.
        func share(with band: Band) -> CGFloat {
            let shared = min(high, band.high) - max(low, band.low)
            let smaller = min(high - low, band.height)
            guard shared > 0, smaller > 0 else { return 0 }
            return shared / smaller
        }

        /// A line of the row is above or below this one: two pieces of one row stand side by side, never one over
        /// the other — two labels of a column are two rows at any angle.
        func covers(_ band: Band) -> Bool {
            bands.contains { $0.line.box.minX < band.line.box.maxX && band.line.box.minX < $0.line.box.maxX }
        }

        mutating func add(_ band: Band) {
            bands.append(band)
            lows += band.low
            highs += band.high
        }
    }
}
