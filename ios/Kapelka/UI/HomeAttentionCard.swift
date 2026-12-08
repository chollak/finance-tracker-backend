import SwiftUI

/// «Нужно внимание» of Home (#815): one card of lines instead of a card each — «Проверить N записей», what waits in the
/// queue, and the nearest regular payments of «Скоро» (two at most). Nothing to look at — no card.
struct HomeAttentionCard: View {
    let review: HomeReview
    /// «2 в очереди»; `nil` — nothing waits.
    let queued: String?
    let soon: [RegularSoon]
    let openReview: () -> Void
    let openQueue: () -> Void

    /// Payments of «Скоро» shown.
    static let soonLimit = 2

    /// Whether the card shows at all.
    static func shows(review: HomeReview, queued: String?, soon: [RegularSoon]) -> Bool {
        !review.isEmpty || queued != nil || !soon.isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Нужно внимание")
                .font(.headline.weight(.bold))
                .foregroundStyle(PastelColor.ink.color)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 4)
            VStack(spacing: 0) {
                if !review.isEmpty {
                    Button(action: openReview) {
                        HomeAttentionLine(
                            icon: .symbol("checklist", background: .pastel("butter"), ink: .pastelInk),
                            title: review.line, caption: review.caption, chevron: true
                        )
                    }
                    .buttonStyle(.rowPress)
                    .accessibilityHint("Открыть список")
                }
                if let queued {
                    if !review.isEmpty {
                        divider
                    }
                    Button(action: openQueue) {
                        HomeAttentionLine(
                            icon: .symbol("clock", background: .track, ink: .ink), title: queued,
                            caption: "Суммы появятся, когда сервер разберёт записи", chevron: true
                        )
                    }
                    .buttonStyle(.rowPress)
                    .accessibilityHint("Открыть запись")
                }
                ForEach(Array(soon.prefix(Self.soonLimit).enumerated()), id: \.element.id) { index, payment in
                    if index > 0 || !review.isEmpty || queued != nil {
                        divider
                    }
                    HomeAttentionLine(
                        icon: .letter(payment.letter, background: .pastel(payment.color)), title: payment.name,
                        caption: "Скоро · \(payment.when)", amount: payment.amount
                    )
                }
            }
            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            // A pressed row lights up to the card's corners, not past them (#824)
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        }
    }

    private var divider: some View {
        Divider().padding(.leading, 68)
    }
}

/// A line of «Нужно внимание»: a 40 pt circle, the title and the caption, then the amount or the chevron.
struct HomeAttentionLine: View {
    enum Icon {
        case symbol(String, background: PastelColor, ink: PastelColor)
        case letter(String, background: PastelColor)
    }

    let icon: Icon
    let title: String
    let caption: String
    var amount: String?
    var chevron = false

    @Environment(\.dynamicTypeSize) private var typeSize

    private var stacked: Bool { typeSize.isAccessibilitySize }

    private func amountText(_ amount: String) -> some View {
        Text(amount)
            .font(.subheadline.weight(.heavy).monospacedDigit())
            .foregroundStyle(PastelColor.ink.color)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
    }

    var body: some View {
        HStack(spacing: 12) {
            circle
                .frame(width: 40, height: 40)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.body.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .lineLimit(2)
                Text(caption)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
                // With accessibility type the amount goes under the words: beside them both broke
                if let amount, stacked {
                    amountText(amount)
                }
            }
            Spacer(minLength: 8)
            if let amount, !stacked {
                amountText(amount)
            }
            if chevron {
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(PastelColor.muted.color)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(minHeight: 64)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var circle: some View {
        switch icon {
        case let .symbol(name, background, ink):
            Image(systemName: name)
                .font(.body.weight(.semibold))
                .foregroundStyle(ink.color)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(background.color, in: Circle())
        case let .letter(letter, background):
            Text(letter)
                .font(.subheadline.weight(.bold))
                .foregroundStyle(PastelColor.pastelInk.color)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(background.color, in: Circle())
        }
    }
}
