import SwiftUI

/// The quick chips over the field (board «Главная», Composer.md «Частые операции», #655): one row that scrolls sideways,
/// pills of 44 points in their category's pastel — the name bold, the amount beside it. A tap writes the expense at once;
/// «Отменить» is on the bar that follows.
struct QuickChipsRow: View {
    let chips: [QuickChip]
    let write: @MainActor (QuickChip) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(chips) { chip in
                    QuickChipButton(chip: chip) { write(chip) }
                }
            }
            .padding(.horizontal, 16)
        }
        .scrollIndicators(.hidden)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Частые траты")
    }
}

private struct QuickChipButton: View {
    let chip: QuickChip
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(chip.name)
                    .font(.subheadline.weight(.bold))
                Text(chip.amount)
                    .font(.subheadline.weight(.medium).monospacedDigit())
                    .opacity(0.75)
            }
            .lineLimit(1)
            .foregroundStyle(PastelColor.pastelInk.color)
            .padding(.horizontal, 16)
            .frame(minHeight: 44)
            .background(PastelColor.pastel(chip.color).color, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.pressable)
        // A pill of the row, not text to read: it grows with the type up to where the row still fits a thumb
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .accessibilityLabel(chip.accessibilityLabel)
    }
}
