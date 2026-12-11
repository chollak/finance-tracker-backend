import SwiftUI

/// The pieces the statement's screens share (boards «Сверка по выписке»): the header with the round «назад», the white
/// card of rows, the headings of groups, the row with its circle, the bottom with the main button.
struct StatementHeader: View {
    let title: String
    let subtitle: String
    let back: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Button(action: back) {
                Image(systemName: "chevron.left")
                    .font(.body.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .frame(width: 44, height: 44)
                    .background(PastelColor.card.color, in: Circle())
            }
            .accessibilityLabel("Назад")
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.title3.weight(.heavy))
                    .foregroundStyle(PastelColor.ink.color)
                Text(subtitle)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }
}

/// A group's heading: «Новые» and «9 операций · −1 284 000 сум · категория угадана» under it.
struct StatementGroupHeading: View {
    let title: String
    let caption: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.title3.weight(.heavy))
                .foregroundStyle(PastelColor.ink.color)
            if let caption {
                Text(caption)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// A small heading over a card: «Файлы», «Карты → счета Kapelka».
struct StatementLabel: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.footnote.weight(.bold))
            .foregroundStyle(PastelColor.muted.color)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 4)
            .accessibilityAddTraits(.isHeader)
    }
}

/// The white card of rows; the rows put `StatementDivider` between them (iOS 17 has no `Group(subviews:)`).
struct StatementCard<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) {
            content
        }
        .padding(.horizontal, 16)
        .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
}

/// The line between two rows of a card.
struct StatementDivider: View {
    var body: some View {
        Rectangle()
            .fill(PastelColor.track.color)
            .frame(height: 1)
    }
}

/// The circle at the start of a row.
enum StatementMark: Equatable {
    /// The category's letter on its pastel.
    case letter(String, color: String)
    /// A dashed «?»: the row waits for an answer (a guessed category shows its letter, #938).
    case question
    /// A symbol on `track`: a file, a card, a move.
    case symbol(String)
}

struct StatementMarkView: View {
    let mark: StatementMark

    var body: some View {
        Group {
            switch mark {
            case let .letter(letter, color):
                Text(letter)
                    .font(.subheadline.weight(.heavy))
                    .foregroundStyle(PastelColor.pastelInk.color)
                    .frame(width: 40, height: 40)
                    .background(PastelColor.pastel(color).color, in: Circle())
            case .question:
                Text("?")
                    .font(.subheadline.weight(.heavy))
                    .foregroundStyle(PastelColor.ink.color)
                    .frame(width: 40, height: 40)
                    .overlay(Circle().strokeBorder(PastelColor.ink.color, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3])))
            case let .symbol(name):
                Image(systemName: name)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(PastelColor.ink.color)
                    .frame(width: 40, height: 40)
                    .background(PastelColor.track.color, in: Circle())
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .accessibilityHidden(true)
    }
}

/// A row: the circle, the name with the caption under it, and what stands at the end — a sum or a control.
struct StatementRow<Trailing: View>: View {
    let mark: StatementMark
    let title: String
    let caption: String
    /// A name without spaces — a file's: one line, cut in the middle rather than broken inside a word.
    let titleInOneLine: Bool
    /// A wide control at the end (a card's account menu): with accessibility type it goes under the text, or the text
    /// is squeezed to nothing.
    let stacksAtLargeType: Bool
    let trailing: Trailing

    @Environment(\.dynamicTypeSize) private var typeSize

    init(mark: StatementMark, title: String, caption: String, titleInOneLine: Bool = false, stacksAtLargeType: Bool = false,
         @ViewBuilder trailing: () -> Trailing) {
        self.mark = mark
        self.title = title
        self.caption = caption
        self.titleInOneLine = titleInOneLine
        self.stacksAtLargeType = stacksAtLargeType
        self.trailing = trailing()
    }

    var body: some View {
        Group {
            if stacksAtLargeType && typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 12) {
                        StatementMarkView(mark: mark)
                        texts
                    }
                    trailing
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                HStack(spacing: 12) {
                    StatementMarkView(mark: mark)
                    texts
                    Spacer(minLength: 8)
                    trailing
                }
            }
        }
        .padding(.vertical, 12)
        .frame(minHeight: 60)
        .contentShape(Rectangle())
    }

    private var texts: some View {
        VStack(alignment: .leading, spacing: 2) {
            // The sizes of the boards, as `RecordLineView`: 15 pt name, 13 pt caption, at most two lines each
            Text(title)
                .font(.subheadline.weight(.bold))
                .foregroundStyle(PastelColor.ink.color)
                .lineLimit(titleInOneLine ? 1 : typeSize.isAccessibilitySize ? 3 : 2)
                .truncationMode(titleInOneLine ? .middle : .tail)
            if !caption.isEmpty {
                Text(caption)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
                    .lineLimit(typeSize.isAccessibilitySize ? 3 : 2)
            }
        }
    }
}

/// The sum at the end of a row: expenses `ink` with «−», income green with «+», a move without a sign.
struct StatementAmount: View {
    let text: String
    var isIncome = false

    var body: some View {
        Text(text)
            .font(.subheadline.weight(.heavy).monospacedDigit())
            .foregroundStyle((isIncome ? PastelColor.income : .ink).color)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .layoutPriority(1)
    }
}

/// The bottom of a step: a line of what is missing or went wrong, and the main button.
struct StatementBottom: View {
    let note: String?
    let title: String
    let enabled: Bool
    let action: () -> Void

    var body: some View {
        VStack(spacing: 10) {
            if let note {
                Text(note)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
            }
            Button(title, action: action)
                .buttonStyle(.pastelPrimary)
                .disabled(!enabled)
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 8)
        .background(PastelColor.background.color)
    }
}
