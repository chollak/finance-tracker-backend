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
            Image(systemName: line.isUrgent ? "exclamationmark.triangle.fill" : "signature")
                .foregroundStyle(line.isUrgent ? Color.orange : Color.secondary)
        }
    }
}
