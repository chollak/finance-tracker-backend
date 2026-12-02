import SwiftUI

/// A filter chip after Pastel (`docs/pastel/components/FilterChips.md`, board «История · «такси» + Наличные»): a pill at
/// least 44 points high; off — `card` with `ink`, white on the grey of the list, on — `primary` with `on-primary`, as
/// the main button (`ChipButtonStyleTests` hold them to the tokens).
struct ChipButtonStyle: ButtonStyle {
    let isOn: Bool

    /// The label's colour and the pill's.
    static func colors(isOn: Bool) -> (text: PastelColor, background: PastelColor) {
        isOn ? (.onPrimary, .primary) : (.ink, .card)
    }

    func makeBody(configuration: Configuration) -> some View {
        let colors = Self.colors(isOn: isOn)
        return configuration.label
            .font(.subheadline.weight(.semibold))
            .lineLimit(1)
            .foregroundStyle(colors.text.color)
            .padding(.horizontal, 16)
            .frame(minHeight: 44)
            .background(colors.background.color, in: Capsule())
            .contentShape(Capsule())
            .opacity(configuration.isPressed ? 0.75 : 1)
    }
}

/// The chips over the history (#483): «Категория» with its menu, then the accounts. A tap on a chosen account lets it go.
struct RecordsFilterChips: View {
    let list: RecordsList

    var body: some View {
        @Bindable var list = list
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                categoryMenu
                ForEach(list.accountChips) { chip in
                    let isOn = list.query.accountId == chip.id
                    Button(chip.name) {
                        list.query.accountId = isOn ? nil : chip.id
                    }
                    .buttonStyle(ChipButtonStyle(isOn: isOn))
                    .accessibilityAddTraits(isOn ? .isSelected : [])
                    .accessibilityHint("Только записи этого счёта")
                }
            }
            .padding(.horizontal, 16)
        }
    }

    private var categoryMenu: some View {
        Menu {
            Button("Все категории") { list.query.categoryId = nil }
            ForEach(list.categoryGroups) { group in
                Section(group.title) {
                    ForEach(group.categories) { category in
                        Button {
                            list.query.categoryId = category.id
                        } label: {
                            if list.query.categoryId == category.id {
                                Label(category.name, systemImage: "checkmark")
                            } else {
                                Text(category.name)
                            }
                        }
                    }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text(list.chosenCategory ?? "Категория")
                Image(systemName: "chevron.down")
                    .font(.caption.weight(.bold))
                    .accessibilityHidden(true)
            }
        }
        .buttonStyle(ChipButtonStyle(isOn: list.query.categoryId != nil))
        .accessibilityLabel(list.chosenCategory.map { "Категория: \($0)" } ?? "Категория")
    }
}

/// A note about an operation the server did not do as asked (#483), in the manner of Pastel's operation card: what
/// happened, which record, and the steps — «Поставить «Кафе»» (one tap), «Показать», «Закрыть».
struct RecordsNoteView: View {
    let note: RecordsNoteCard
    let list: RecordsList

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: note.retry == nil ? "exclamationmark.circle" : "arrow.triangle.2.circlepath")
                    .foregroundStyle(.orange)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(note.text)
                        .font(.body.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    if let subject = note.subject {
                        Text(subject)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 0)
                Button {
                    Task { await list.dismissNote(note.id) }
                } label: {
                    Image(systemName: "xmark")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Закрыть")
            }
            HStack(spacing: 8) {
                if let retry = note.retry {
                    Button(retry) {
                        Task { await list.retryNote(note.id) }
                    }
                    .buttonStyle(ChipButtonStyle(isOn: true))
                }
                if note.canShow {
                    Button("Показать") {
                        list.showNote(note.id)
                    }
                    .buttonStyle(ChipButtonStyle(isOn: false))
                }
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
    }
}
