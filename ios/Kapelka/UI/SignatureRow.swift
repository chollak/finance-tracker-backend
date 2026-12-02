import SwiftUI

/// The settings' row about this build's signature (#450). Less than two days left — bold, with an orange sign: the
/// text stays the primary colour, orange text on white is too faint to read.
struct SignatureRow: View {
    let line: SignatureLine

    var body: some View {
        Label {
            // Whole at the largest type too: the date is the point of the row
            Text(line.text)
                .fixedSize(horizontal: false, vertical: true)
                .fontWeight(line.isUrgent ? .semibold : .regular)
        } icon: {
            SignatureIcon(isUrgent: line.isUrgent)
        }
    }
}

/// The row's sign: the pen as usual, an orange triangle when urgent. Both take the width of the wider glyph at the
/// current type size, so the text does not move when the line turns urgent (#460).
struct SignatureIcon: View {
    private static let usual = "signature"
    private static let urgent = "exclamationmark.triangle.fill"

    let isUrgent: Bool

    var body: some View {
        ZStack {
            // Not drawn: they only hold the width
            Image(systemName: Self.usual).hidden()
            Image(systemName: Self.urgent).hidden()
            Image(systemName: isUrgent ? Self.urgent : Self.usual)
                .foregroundStyle(isUrgent ? Color.orange : Color.secondary)
        }
    }
}
