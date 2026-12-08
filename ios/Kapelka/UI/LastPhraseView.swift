import SwiftUI

/// The card «Последняя фраза» (FT-252), in Pastel since #652: a `List` section on `card`, the heard phrase over its
/// lines, each line as a row of «Записи» — a sign in a circle, the text bold, the explanation muted. A written line
/// opens its record in «Записи»; «Удалить» does what the phrase's state allows.
struct LastPhraseSection: View {
    let phrase: LastPhrase
    let open: (OpenTarget) -> Void
    let openSettings: () -> Void
    let sendNow: () -> Void
    /// «Отправить ещё раз» of a phrase that does not go (#610).
    let retry: (UUID) -> Void
    let delete: (LastPhrase.Deletion) -> Void
    /// A button of the assistant's answer (#896): its action, and whether it is «Отменить».
    var act: (JSONValue, Bool) -> Void = { _, _ in }

    var body: some View {
        Section {
            Text(phrase.heard)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(PastelColor.muted.color)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 4)
                .cardRow()
            ForEach(phrase.lines) { line in
                Group {
                    if let target = line.opens {
                        Button {
                            open(target)
                        } label: {
                            LastPhraseLineView(line: line, opens: true)
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Открыть во вкладке «Записи»")
                    } else {
                        LastPhraseLineView(line: line, opens: false)
                    }
                }
                .cardRow()
            }
            if let footnote = phrase.footnote {
                Text(footnote)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
                    .id(Part.footnote)
                    .cardRow()
            }
            if let requestId = phrase.requestId {
                Text(RequestId.line(requestId))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(PastelColor.muted.color)
                    .textSelection(.enabled)
                    .id(Part.requestId)
                    .cardRow()
            }
            if let assistant = phrase.assistant {
                assistantButtons(assistant)
            }
            if let note = phrase.note {
                Text(note)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(PastelColor.ink.color)
                    .id(Part.note)
                    .cardRow()
            }
            if phrase.opensSettings {
                Button("Настройки", action: openSettings)
                    .buttonStyle(.pastelSecondary)
                    .id(Part.settings)
                    .cardRow()
            }
            if phrase.offersSendNow {
                Button("Отправить сейчас", action: sendNow)
                    .buttonStyle(.pastelSecondary)
                    .id(Part.sendNow)
                    .cardRow()
            }
            if phrase.offersRetry, let id = phrase.id {
                Button("Отправить ещё раз") { retry(id) }
                    .buttonStyle(.pastelSecondary)
                    .id(Part.retry)
                    .cardRow()
            }
            if let deletion = phrase.deletion {
                Button(role: .destructive) {
                    delete(deletion)
                } label: {
                    // Not a `Label`: in a list row it puts the sign in a column of its own, far from the word
                    HStack(spacing: 8) {
                        Image(systemName: Self.deleteSymbol(deletion))
                        Text(Self.deleteTitle(deletion))
                    }
                    .font(.subheadline.weight(.bold))
                    .frame(minHeight: 44)
                }
                .buttonStyle(.borderless)
                // Red, as the swipes: the screen's black-or-white tint would make it white on white in the dark theme
                .foregroundStyle(.red)
                .accessibilityLabel(Self.deleteLabel(deletion))
                .id(Part.delete)
                .cardRow()
            }
        } header: {
            CaptureSectionHeader(title: "Последняя фраза")
        }
    }

    /// The assistant's buttons (#896), as on «Спросить Kapelka»: records to choose from, else the confirmation, else
    /// «Отменить» of the change made. They wait while a tap is on its way.
    @ViewBuilder
    private func assistantButtons(_ assistant: LastPhrase.Assistant) -> some View {
        if !assistant.choices.isEmpty {
            ForEach(Array(assistant.choices.enumerated()), id: \.offset) { index, choice in
                Button(choice.label) { act(choice.action, false) }
                    .buttonStyle(.pastelSecondary)
                    .disabled(assistant.acting)
                    .id(index == assistant.choices.count - 1 ? Part.assistant : "\(Part.assistant)-\(index)")
                    .cardRow()
            }
        } else if let confirm = assistant.confirm {
            Button(confirm.label) { act(confirm.action, false) }
                .buttonStyle(.pastelPrimary)
                .disabled(assistant.acting)
                .id(Part.assistant)
                .cardRow()
        } else if let undo = assistant.undo {
            Button("Отменить") { act(undo, true) }
                .buttonStyle(.pastelSecondary)
                .disabled(assistant.acting)
                .id(Part.assistant)
                .cardRow()
        }
    }

    /// The rows under the lines, by their ids in the list; a line's id is its own.
    private enum Part {
        static let assistant = "last-phrase-assistant"
        static let footnote = "last-phrase-footnote"
        static let requestId = "last-phrase-request-id"
        static let note = "last-phrase-note"
        static let settings = "last-phrase-settings"
        static let sendNow = "last-phrase-send-now"
        static let retry = "last-phrase-retry"
        static let delete = "last-phrase-delete"
    }

    /// The card's last row, for `ScrollViewReader`: «Удалить», else the last button, note or line.
    nonisolated static func end(of phrase: LastPhrase) -> String {
        if phrase.deletion != nil { return Part.delete }
        if phrase.offersRetry { return Part.retry }
        if phrase.offersSendNow { return Part.sendNow }
        if phrase.opensSettings { return Part.settings }
        if phrase.note != nil { return Part.note }
        if phrase.assistant != nil { return Part.assistant }
        if phrase.requestId != nil { return Part.requestId }
        if phrase.footnote != nil { return Part.footnote }
        return phrase.lines.last?.id ?? Part.footnote
    }

    /// «Убрать» for a phrase that does not go, as the decision of #610 names it; «Удалить» for the rest.
    private static func deleteTitle(_ deletion: LastPhrase.Deletion) -> String {
        if case .stuck = deletion { return "Убрать" }
        return "Удалить"
    }

    /// The cross of the swipe «Убрать» on «Записать» (FT-220) for a phrase that does not go.
    private static func deleteSymbol(_ deletion: LastPhrase.Deletion) -> String {
        if case .stuck = deletion { return "xmark" }
        return "trash"
    }

    private static func deleteLabel(_ deletion: LastPhrase.Deletion) -> String {
        switch deletion {
        case .fromPhone: "Удалить с телефона"
        case .stuck: "Убрать с телефона"
        case let .onServer(items) where items.count > 1: "Удалить \(WrittenText.records(items.count))"
        case .onServer: "Удалить запись"
        }
    }
}

private struct LastPhraseLineView: View {
    let line: LastPhrase.Line
    let opens: Bool

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // At the accessibility sizes the explanation goes under the sign and the chevron gives the text its room —
        // beside them «Записал» broke by syllables
        let large = typeSize.isAccessibilitySize
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 12) {
                // «Отправляю» → «Записал»: the new sign pops in instead of switching (polish 2026-12-08)
                CaptureSign {
                    icon
                        .id(String(describing: line.kind))
                        .transition(.scale(scale: 0.4).combined(with: .opacity))
                }
                .motion(.snappy, value: line.kind)
                VStack(alignment: .leading, spacing: 2) {
                    Text(line.text)
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle((line.kind == .deleted ? PastelColor.muted : .ink).color)
                        // A record deleted on the server is struck out; the phrase taken off the phone stays readable:
                        // «уже уходила на сервер, проверьте „Записи“» says what to do (UX audit 2026-12-06)
                        .strikethrough(line.kind == .deleted && line.id != LastPhrase.removedLineId)
                        .fixedSize(horizontal: false, vertical: true)
                    if !large {
                        explanation
                    }
                }
                if opens, !large {
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(PastelColor.muted.color)
                        .accessibilityHidden(true)
                } else {
                    Spacer(minLength: 0)
                }
            }
            if large {
                explanation
            }
        }
        .padding(.vertical, 4)
        .frame(minHeight: RecordLineView.minHeight)
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private var explanation: some View {
        switch line.explanation {
        case let .assumed(lines)?:
            let title = Text(RecordReview.assumedTitle).fontWeight(.semibold)
            Text("\(title)\n\(lines.joined(separator: "\n"))")
                .font(.footnote.weight(.medium))
                .foregroundStyle(PastelColor.muted.color)
                .fixedSize(horizontal: false, vertical: true)
        case .unsure?:
            Text(RecordReview.unsureText)
                .font(.footnote.weight(.medium))
                .foregroundStyle(PastelColor.muted.color)
        case nil:
            EmptyView()
        }
    }

    @ViewBuilder
    private var icon: some View {
        switch line.kind {
        case .sending:
            // New each time: in a reused `List` row a spinner stayed blank (seen in the simulator)
            ProgressView()
                .tint(PastelColor.ink.color)
                .id(UUID())
        case .review:
            Image(systemName: "exclamationmark")
                .foregroundStyle(.orange)
        default:
            Image(systemName: Self.systemImage(line.kind))
        }
    }

    /// Plain signs: the circle around them is `CaptureSign`'s.
    private static func systemImage(_ kind: LastPhrase.Line.Kind) -> String {
        switch kind {
        case .sending: "arrow.up"
        case .offline: "wifi.slash"
        case .noAnswer, .later: "clock"
        case .busy: "hourglass"
        case .notConfigured: "gearshape"
        case .tokenRefused: "key"
        case .written: "checkmark"
        case .review: "exclamationmark"
        case .deleted: "trash"
        case .withoutAmount, .notFound: "questionmark"
        case .notWritten, .refused: "xmark"
        case .stuck: "exclamationmark.triangle"
        case .assistant: "text.bubble"
        }
    }
}

/// A sign of a row on «Записать» (#652): in a circle of `track` as big as a category's circle on «Записи» (40 pt), so
/// the card's lines and the queue's rows stand in line with the records.
struct CaptureSign<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        content()
            .font(.subheadline.weight(.bold))
            .foregroundStyle(PastelColor.ink.color)
            .frame(width: RecordLineView.circle, height: RecordLineView.circle)
            .background(PastelColor.track.color, in: Circle())
            // The circle does not grow with the type: it is a sign, not text to read
            .dynamicTypeSize(...DynamicTypeSize.xLarge)
            .accessibilityHidden(true)
    }
}

extension View {
    /// A row of a Pastel card in a `List`: `card` under it, no separator, the card's margins.
    func cardRow() -> some View {
        listRowBackground(PastelColor.card.color)
            .listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
    }
}
