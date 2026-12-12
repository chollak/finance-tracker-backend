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

/// The filters over the history (#483, #817, #959): one row of pills — «Расходы» and «Доходы», each on or off with a
/// tap, then «Месяц», «Категория», «Счёт», each a menu with «Все …» first; a chosen value names its pill. They narrow
/// together with the search.
struct RecordsFilterChips: View {
    let list: RecordsList

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                kindChip(.expense, "Расходы")
                kindChip(.income, "Доходы")
                monthMenu
                categoryMenu
                if !list.accountChips.isEmpty {
                    accountMenu
                }
            }
        }
        // The pills start where the days' cards start (#886): the list's own margin is enough
        .scrollClipDisabled()
    }

    private func kindChip(_ kind: Record.Kind, _ title: String) -> some View {
        let isOn = list.query.kind == kind
        return Button(title) { list.toggleKind(kind) }
            .buttonStyle(ChipButtonStyle(isOn: isOn))
            .accessibilityAddTraits(isOn ? .isSelected : [])
            .accessibilityHint(isOn ? "Показать все записи" : "Показать только \(title.lowercased())")
    }

    private var monthMenu: some View {
        Menu {
            Button("Все месяцы") { list.query.month = nil }
            ForEach(list.monthChips) { month in
                choice(month.name, isOn: list.query.month == month.id) { list.query.month = month.id }
            }
        } label: {
            RecordsFilterLabel(title: list.chosenMonth ?? "Месяц")
        }
        .buttonStyle(ChipButtonStyle(isOn: list.query.month != nil))
        .accessibilityLabel(list.chosenMonth.map { "Месяц: \($0)" } ?? "Месяц")
    }

    private var categoryMenu: some View {
        Menu {
            Button("Все категории") { list.query.categoryId = nil }
            ForEach(list.offeredCategoryGroups) { group in
                Section(group.title) {
                    ForEach(group.categories) { category in
                        choice(category.name, isOn: list.query.categoryId == category.id) {
                            list.query.categoryId = category.id
                        }
                    }
                }
            }
        } label: {
            RecordsFilterLabel(title: list.chosenCategory ?? "Категория")
        }
        .buttonStyle(ChipButtonStyle(isOn: list.query.categoryId != nil))
        .accessibilityLabel(list.chosenCategory.map { "Категория: \($0)" } ?? "Категория")
    }

    private var accountMenu: some View {
        Menu {
            Button("Все счета") { list.query.accountId = nil }
            ForEach(list.accountChips) { account in
                choice(account.name, isOn: list.query.accountId == account.id) { list.query.accountId = account.id }
            }
        } label: {
            RecordsFilterLabel(title: list.chosenAccount ?? "Счёт")
        }
        .buttonStyle(ChipButtonStyle(isOn: list.query.accountId != nil))
        .accessibilityLabel(list.chosenAccount.map { "Счёт: \($0)" } ?? "Счёт")
    }

    private func choice(_ title: String, isOn: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            if isOn {
                Label(title, systemImage: "checkmark")
            } else {
                Text(title)
            }
        }
    }
}

/// A filter pill's face: the value or the filter's name, and the chevron of its menu.
private struct RecordsFilterLabel: View {
    let title: String

    var body: some View {
        HStack(spacing: 4) {
            Text(title)
            Image(systemName: "chevron.down")
                .font(.caption.weight(.bold))
                .accessibilityHidden(true)
        }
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
