import SwiftUI

/// Pastel's spacing on iOS (`docs/pastel/tokens.json`, `spacing`: a 4 pt step), and the one layout of the three tabs
/// (#886). Shukur 2026-12-08: every tab looked different — a small title in the middle on «Главная» and «Обзор», a large
/// one on the left in «Записи» — and the blocks stood too close for the eye to tell where one ends. So the tabs share one
/// frame: the large title on the left that folds into the bar as the page scrolls (Apple's top-level screens), the
/// settings in the same corner, the same grey, the same side margins, and a gap between sections that is clearly
/// larger than the gap inside one — the eye groups by distance first.
enum PastelSpace {
    /// `space-1`: between an icon and its words.
    static let xxs: CGFloat = 4
    /// `space-2`: between chips, between a section's heading and the day line under it.
    static let xs: CGFloat = 8
    /// `space-3`: between cards of one section, between tiles.
    static let s: CGFloat = 12
    /// `space-4`: the screen's side margins, the padding of tiles and lists.
    static let m: CGFloat = 16
    /// `space-5`: the padding of the hero cards.
    static let l: CGFloat = 20
    /// `space-6`: under the last block, over the field «Записать…».
    static let xl: CGFloat = 24
    /// Between the sections of a tab: «Баланс», «Последние операции», «По категориям», «Дальше».
    static let section: CGFloat = 32
}

/// The corners of Pastel (`radius`).
enum PastelRadius {
    /// A row's press highlight inside a card.
    static let row: CGFloat = 16
    /// `radius-card`: lists, tiles, cards.
    static let card: CGFloat = 24
    /// `radius-hero`: the black card on top of a tab.
    static let hero: CGFloat = 28
}

/// The few kinds of text of the tabs (#886): four sizes instead of a dozen ways of writing one.
enum PastelText {
    /// The heading of a section: «Последние операции», «По категориям».
    static let section: Font = .title3.weight(.bold)
    /// A row's name, a tile's sum, a line's title.
    static let rowTitle: Font = .subheadline.weight(.bold)
    /// The words under a name, a day over its rows, a note under a card.
    static let caption: Font = .footnote.weight(.medium)
    /// A link of a section's heading: «Все».
    static let link: Font = .subheadline.weight(.bold)
}

/// The scroll of a tab: its sections `PastelSpace.section` apart, the side margins, the grey under it, and room at the
/// bottom for «Записать…» and the tabs.
struct TabScroll<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: PastelSpace.section) {
                content
            }
            .padding(.horizontal, PastelSpace.m)
            .padding(.top, PastelSpace.xs)
            .padding(.bottom, PastelSpace.xl)
        }
        // The last lines clear «Записать…» and the tabs over the bottom (UX audit 2026-12-06)
        .contentMargins(.bottom, TabFrame.bottomClearance, for: .scrollContent)
        .background(PastelColor.background.color.ignoresSafeArea())
    }
}

/// The frame every tab wears (#886): the large title, the settings in the top right corner, Pastel's grey.
struct TabFrame: ViewModifier {
    let title: String
    let openSettings: () -> Void

    /// Over the field «Записать…» and the tabs.
    static let bottomClearance: CGFloat = 72

    func body(content: Content) -> some View {
        content
            .background(PastelColor.background.color.ignoresSafeArea())
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    SettingsButton(action: openSettings)
                }
            }
    }
}

extension View {
    /// The tab's title on the left, large, and the settings button (#886).
    func tabFrame(_ title: String, openSettings: @escaping () -> Void) -> some View {
        modifier(TabFrame(title: title, openSettings: openSettings))
    }
}

/// The heading of a section, the same on every tab (#886): the title on the left, a link on the right («Все ›»), and
/// a quiet note under it when it has one.
struct SectionHeader<Trailing: View>: View {
    let title: String
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: PastelSpace.xs) {
            Text(title)
                .font(PastelText.section)
                .foregroundStyle(PastelColor.ink.color)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: PastelSpace.xs)
            trailing
        }
        .padding(.horizontal, PastelSpace.xxs)
        .frame(minHeight: 44)
    }
}

extension SectionHeader where Trailing == EmptyView {
    init(_ title: String) {
        self.title = title
        trailing = EmptyView()
    }
}

extension SectionHeader {
    init(_ title: String, @ViewBuilder trailing: () -> Trailing) {
        self.title = title
        self.trailing = trailing()
    }
}

/// «Все ›» of a section's heading: a 44 pt target.
struct SectionLink: View {
    let title: String
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 2) {
                Text(title)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.bold))
                    .accessibilityHidden(true)
            }
            .font(PastelText.link)
            .foregroundStyle(PastelColor.ink.color)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(label)
    }
}

/// A section: its heading and, `PastelSpace.xs` under it, its cards `PastelSpace.s` apart.
struct TabSection<Header: View, Content: View>: View {
    @ViewBuilder let header: Header
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: PastelSpace.xs) {
            header
            VStack(alignment: .leading, spacing: PastelSpace.s) {
                content
            }
        }
    }
}

/// A note under a card, in the card's margins: quiet and short.
struct SectionNote: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(PastelText.caption)
            .foregroundStyle(PastelColor.muted.color)
            .padding(.horizontal, PastelSpace.xxs)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// «Сегодня», «Вчера», «5 декабря» over a day's rows: the same on Home and in «Записи».
struct DayTitle: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(PastelColor.muted.color)
            .padding(.horizontal, PastelSpace.xxs)
            .accessibilityAddTraits(.isHeader)
    }
}
