import SwiftUI

/// One row of «Требует внимания» in Pastel (#652): the sign in a circle as on «Записи», the phrase bold, when it was
/// said and why it is here muted; «Отправить ещё раз» and «Убрать» under a record that does not go (#610). Not private
/// for the screenshots.
struct CaptureRowView: View {
    let row: CaptureRow
    let retry: (UUID) -> Void
    let remove: (UUID) -> Void
    /// «Удалить» / «Убрать» of the row's «…» (#908): what the swipes of the list did before.
    var delete: (() -> Void)?
    var dismiss: (() -> Void)?
    /// «Исправить» (#923): the phrase back into the field.
    var edit: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                CaptureSign {
                    Image(systemName: row.kind.systemImage)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.text)
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(row.status)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(PastelColor.muted.color)
                    if let reason = row.reason {
                        Text(reason)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(PastelColor.muted.color)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 0)
                if delete != nil || dismiss != nil || edit != nil {
                    menu
                }
            }
            if row.canRetry || row.canRemove {
                // Borderless: two buttons in one row of a `List`, each its own tap
                HStack(spacing: 8) {
                    if row.canRetry {
                        Button("Отправить ещё раз") { retry(row.id) }
                            .buttonStyle(.pastelSecondary)
                    }
                    if row.canRemove {
                        Button("Убрать", role: .destructive) { remove(row.id) }
                            .buttonStyle(.borderless)
                            .font(.subheadline.weight(.bold))
                            // Red, as the swipes: the screen's tint would make it white on white in the dark theme
                            .foregroundStyle(.red)
                            .frame(minHeight: 44)
                    }
                }
            }
        }
        .padding(.vertical, 4)
        .frame(minHeight: RecordLineView.minHeight)
        .accessibilityElement(children: .contain)
    }

    private var menu: some View {
        Menu {
            if let edit {
                Button("Исправить", systemImage: "pencil", action: edit)
            }
            if let delete {
                Button("Удалить", systemImage: "trash", role: .destructive, action: delete)
            }
            if let dismiss {
                Button("Убрать", systemImage: "xmark", action: dismiss)
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(.body.weight(.bold))
                .foregroundStyle(PastelColor.muted.color)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Действия: \(row.text)")
    }
}
