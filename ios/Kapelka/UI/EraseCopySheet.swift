import SwiftUI

/// The confirmation of «Стереть записи с телефона» (#508): a sheet from the bottom, as Pastel has every popup
/// (`docs/pastel/components/Sheet.md`) — not `confirmationDialog`, which iOS 26 shows as a popover over the row. What goes,
/// what stays, «Стереть» as the sheet's one main button and «Отмена» beside it. On «вы», as the sign-in screen.
struct EraseCopySheet: View {
    let erase: () -> Void
    let cancel: () -> Void

    @Environment(\.dynamicTypeSize) private var typeSize

    static let title = "Стереть записи с телефона?"
    /// What goes: the copy and the edits that wait for the sign-in — they never reach the server.
    static let erased = "Сотрутся записи на телефоне и правки, которые ждут входа. На сервере записи останутся."
    /// What stays: the queue and the settings; phrases and payments need no sign-in.
    static let kept = "Фразы и оплаты Apple\u{00A0}Pay из очереди уйдут на сервер, как раньше. Адрес сервера и токен останутся."
    static let confirm = "Стереть"
    static let dismiss = "Отмена"

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(Self.title)
                    .font(.title3.weight(.bold))
                    .accessibilityAddTraits(.isHeader)
                Text(Self.erased)
                Text(Self.kept)
                    .foregroundStyle(.secondary)
                VStack(spacing: 12) {
                    Button(Self.confirm, role: .destructive, action: erase)
                        .buttonStyle(.pastelPrimary)
                    Button(Self.dismiss, role: .cancel, action: cancel)
                        .buttonStyle(.pastelSecondary)
                }
                .padding(.top, 12)
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 16)
            .padding(.top, 24)
            .padding(.bottom, 24)
        }
        .scrollBounceBehavior(.basedOnSize)
        .presentationDetents(Self.detents(at: typeSize))
        .presentationDragIndicator(.visible)
    }

    /// Half a screen holds the text and both buttons; at the accessibility sizes only the whole one does.
    static func detents(at size: DynamicTypeSize) -> Set<PresentationDetent> {
        size.isAccessibilitySize ? [.large] : [.medium]
    }
}
