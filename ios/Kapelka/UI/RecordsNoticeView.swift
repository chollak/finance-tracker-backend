import SwiftUI

extension View {
    /// The bar of «Записи»' list at the bottom of a tab, over the tab bar — the same one on «Записи» and «Записать»
    /// (FT-252): «Удалить» on the card deletes through the list, and «Вернуть» is where the tap was. VoiceOver hears it
    /// once, from `RootView`.
    func recordsNoticeBar(_ list: RecordsList) -> some View {
        modifier(RecordsNoticeBarModifier(list: list))
    }
}

/// A modifier of its own (#658): the bar's changes draw the modifier again, not the screen under it — the tab's body,
/// with the whole list, is not worked out again for each «Удалено». The animation is the screen's as before.
private struct RecordsNoticeBarModifier: ViewModifier {
    let list: RecordsList

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .bottom) {
                if let notice = list.notice {
                    RecordsNoticeView(
                        notice: notice,
                        restore: { Task { await list.restoreDeleted() } },
                        dismiss: list.dismissNotice,
                        undoWrite: { Task { await list.undoWritten() } },
                        undoConfirmed: { Task { await list.undoConfirmed() } }
                    )
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .motion(.default, value: list.notice)
    }
}

/// The bar at the bottom of «Записи» and «Записать» (FT-221, FT-252): what went wrong with an edit, then «Удалено»
/// («Удалено 2» for the records of a phrase) with «Вернуть». Plain
/// `Text` and `Button` over the tab bar. While «Вернуть» is on its way the button is off next to a `ProgressView`.
/// At the accessibility sizes the button goes under the text: side by side both broke by syllables («Уда-лено»).
/// VoiceOver closes the bar with «Закрыть» or the escape gesture — with it on the bar does not go by itself.
struct RecordsNoticeView: View {
    let notice: RecordsNotice
    let restore: () -> Void
    let dismiss: () -> Void
    /// «Отменить» of a quick chip (#655).
    var undoWrite: () -> Void = {}
    /// «Отменить» of «Ок» in «Проверить».
    var undoConfirmed: () -> Void = {}

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let message = notice.message {
                Text(message)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let written = notice.written {
                actionRow(written.label, button: "Отменить", busy: written.isUndoing, action: undoWrite)
            }
            if let confirmed = notice.confirmed {
                actionRow(confirmed.label, button: "Отменить", busy: confirmed.isUndoing, action: undoConfirmed)
            }
            if let undo = notice.undo {
                // «Отменить», as every undo of the app and the rule of «Пастель» (#927)
                actionRow(undo.label, button: "Отменить", busy: undo.isRestoring, action: restore)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.vertical, 10)
        .frame(minHeight: 44)
        .background(.bar)
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: "Закрыть", dismiss)
        .accessibilityAction(.escape, dismiss)
    }

    /// «Удалено · Вернуть», «Записано: Кофе · 25 000 сум · Отменить» (#655).
    private func actionRow(_ label: String, button: String, busy: Bool, action: @escaping () -> Void) -> some View {
        let layout = RecordRowLayout.stacks(at: typeSize)
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Text(label)
                .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 8) {
                if busy {
                    ProgressView()
                }
                Button(button, action: action)
                    .buttonStyle(.pastelSecondary)
                    .disabled(busy)
            }
        }
    }
}
