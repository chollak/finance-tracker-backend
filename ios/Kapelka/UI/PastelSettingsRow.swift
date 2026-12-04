import SwiftUI

/// A row of the settings as `SettingsList` of «Пастель» draws it (#654): a 40 pt circle on `track` with a line icon, the
/// title bold, under it the current state in `muted`. The chevron is the system's, from the `NavigationLink` around it.
/// A warning puts an orange sign in the circle; the text stays `ink`: orange text on white is too faint (#450).
struct PastelSettingsRow: View {
    let icon: String
    let title: String
    let subtitle: String
    var isWarning = false

    @ScaledMetric(relativeTo: .body) private var circle: CGFloat = 40
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // At the accessibility sizes the circle goes above the text: beside it, it leaves a word a line (#654)
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 12))
        layout {
            Image(systemName: isWarning ? "exclamationmark.triangle.fill" : icon)
                .font(.body.weight(.medium))
                .foregroundStyle(isWarning ? Color.orange : PastelColor.ink.color)
                .frame(width: circle, height: circle)
                .background(PastelColor.track.color, in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.body.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(isWarning ? PastelColor.ink.color : PastelColor.muted.color)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

extension View {
    /// The Pastel grounds of a settings screen: the page `background`, the cards `card` — both themes (#654).
    func pastelSettingsList() -> some View {
        scrollContentBackground(.hidden)
            .background(PastelColor.background.color.ignoresSafeArea())
    }

    /// A settings card's ground: `card` of «Пастель», not the system's grouped grey.
    func pastelCard() -> some View {
        listRowBackground(PastelColor.card.color)
    }
}
