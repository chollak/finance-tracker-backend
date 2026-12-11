import SwiftUI

/// The answer to the last phrase on «Записать» (FT-252), compact since #908: the phrase in quotes, one headline with its
/// sign — «Отправляю…» with a spinner that becomes the check drawn in, in the same place; under it the records as short
/// lines when there are several. A single record written shows its amount large and «кофе · Кафе · Карта» under it
/// (#937), and the card's buttons — «Изменить», «Отменить» — go in a row of their own under the words: beside them the
/// words broke a word to a line. The card sits right over the field, so with the keyboard up it is in sight without
/// scrolling.
struct LastPhraseCardView: View {
    let phrase: LastPhrase
    let open: (OpenTarget) -> Void
    let openSettings: () -> Void
    let sendNow: () -> Void
    /// «Отправить ещё раз» of a phrase that does not go (#610).
    let retry: (UUID) -> Void
    let delete: (LastPhrase.Deletion) -> Void
    /// A button of the assistant's answer (#896): its action, and whether it is «Отменить».
    var act: (JSONValue, Bool) -> Void = { _, _ in }
    /// «Изменить» of a single record written (#937): its card over «Записать»; `nil` — no button.
    var edit: ((String) -> Void)? = nil

    var body: some View {
        let headline = LastPhraseHeadline.of(phrase)
        VStack(alignment: .leading, spacing: 10) {
            Text(phrase.heard)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(PastelColor.muted.color)
                .lineLimit(3)
            headlineRow(headline)
            if headline.showsLines {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(phrase.lines) { line in
                        lineRow(line)
                            .transition(.opacity.combined(with: .move(edge: .top)))
                    }
                }
            } else if let line = phrase.lines.first, line.explanation != nil {
                LastPhraseExplanation(explanation: line.explanation)
                    .padding(.leading, LastPhraseSign.size + 12)
            }
            buttons(headline)
            extras
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .motion(.snappy, value: phrase.progress)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Последняя фраза")
    }

    /// The single record written: the one the headline is about, `nil` with several lines.
    private func single(_ headline: LastPhraseHeadline) -> LastPhrase.Line? {
        headline.showsLines ? nil : phrase.lines.first
    }

    /// The sign and the headline. A single written line opens its record.
    private func headlineRow(_ headline: LastPhraseHeadline) -> some View {
        Group {
            if let target = single(headline)?.opens {
                Button {
                    open(target)
                } label: {
                    headlineLabel(headline)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Открыть во вкладке «Записи»")
            } else {
                headlineLabel(headline)
            }
        }
    }

    /// Under the words, in a row of their own (#937): «Изменить» of a single record, then the card's «Отменить» /
    /// «Удалить» / «Убрать».
    @ViewBuilder
    private func buttons(_ headline: LastPhraseHeadline) -> some View {
        let editable = single(headline).flatMap { line in
            line.written != nil ? line.record : nil
        }
        let editId = edit == nil ? nil : editable
        if editId != nil || phrase.deletion != nil {
            HStack(spacing: 8) {
                if let editId, let edit {
                    Button("Изменить") { edit(editId) }
                        .buttonStyle(CardPillStyle(destructive: false))
                        .accessibilityHint("Сумма, категория, счёт, дата")
                }
                if let deletion = phrase.deletion {
                    Button(Self.deleteTitle(deletion)) { delete(deletion) }
                        .buttonStyle(CardPillStyle(destructive: deletion.isFromPhone))
                        .accessibilityLabel(Self.deleteLabel(deletion))
                }
            }
            .padding(.leading, LastPhraseSign.size + 12)
            .transition(.opacity)
        }
    }

    private func headlineLabel(_ headline: LastPhraseHeadline) -> some View {
        HStack(spacing: 12) {
            LastPhraseSign(kind: headline.kind)
            if let line = single(headline), let written = line.written {
                writtenLabel(written, review: line.kind == .review)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(headline.title)
            } else {
                Text(headline.title)
                    .font(.headline.weight(.heavy))
                    .foregroundStyle((headline.kind == .deleted ? PastelColor.muted : .ink).color)
                    .fixedSize(horizontal: false, vertical: true)
                    .contentTransition(.opacity)
            }
            Spacer(minLength: 0)
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }

    /// «−45 000 сум» large, «кофе · Кафе · Карта» under it, and «Проверьте» when the server is unsure (#937).
    private func writtenLabel(_ written: LastPhrase.Line.Written, review: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(written.amount)
                .font(.title2.weight(.heavy).monospacedDigit())
                .foregroundStyle((written.amount.hasPrefix("+") ? PastelColor.income : .ink).color)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            if !written.details.isEmpty {
                Text(written.details)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(PastelColor.muted.color)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if review {
                Text("Проверьте")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(Color.orange)
            }
        }
        .transition(.opacity)
    }

    @ViewBuilder
    private func lineRow(_ line: LastPhrase.Line) -> some View {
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

    /// Under the lines: what the card cannot know, the request's number, the assistant's buttons, the note and the
    /// steps the phrase offers.
    @ViewBuilder
    private var extras: some View {
        if let footnote = phrase.footnote {
            Text(footnote)
                .font(.footnote.weight(.medium))
                .foregroundStyle(PastelColor.muted.color)
                .fixedSize(horizontal: false, vertical: true)
        }
        if let requestId = phrase.requestId {
            Text(RequestId.line(requestId))
                .font(.caption.monospacedDigit())
                .foregroundStyle(PastelColor.muted.color)
                .textSelection(.enabled)
        }
        if let assistant = phrase.assistant {
            assistantButtons(assistant)
        }
        if let note = phrase.note {
            Text(note)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(PastelColor.ink.color)
                .fixedSize(horizontal: false, vertical: true)
        }
        if phrase.opensSettings {
            Button("Настройки", action: openSettings)
                .buttonStyle(.pastelSecondary)
        }
        if phrase.offersSendNow {
            Button("Отправить сейчас", action: sendNow)
                .buttonStyle(.pastelSecondary)
        }
        if phrase.offersRetry, let id = phrase.id {
            Button("Отправить ещё раз") { retry(id) }
                .buttonStyle(.pastelSecondary)
        }
    }

    /// The assistant's buttons (#896), as on «Спросить Kapelka»: records to choose from, else the confirmation, else
    /// «Отменить» of the change made. They wait while a tap is on its way.
    @ViewBuilder
    private func assistantButtons(_ assistant: LastPhrase.Assistant) -> some View {
        if !assistant.choices.isEmpty {
            ForEach(Array(assistant.choices.enumerated()), id: \.offset) { _, choice in
                Button(choice.label) { act(choice.action, false) }
                    .buttonStyle(.pastelSecondary)
                    .disabled(assistant.acting)
            }
        } else if let confirm = assistant.confirm {
            Button(confirm.label) { act(confirm.action, false) }
                .buttonStyle(.pastelPrimary)
                .disabled(assistant.acting)
        } else if let undo = assistant.undo {
            Button("Отменить") { act(undo, true) }
                .buttonStyle(.pastelSecondary)
                .disabled(assistant.acting)
        }
    }

    /// «Отменить» for written records — the bar then offers «Вернуть»; «Удалить» for a phrase still on the phone;
    /// «Убрать» for one that does not go, as the decision of #610 names it.
    static func deleteTitle(_ deletion: LastPhrase.Deletion) -> String {
        switch deletion {
        case .onServer: "Отменить"
        case .fromPhone: "Удалить"
        case .stuck: "Убрать"
        }
    }

    static func deleteLabel(_ deletion: LastPhrase.Deletion) -> String {
        switch deletion {
        case .fromPhone: "Удалить с телефона"
        case .stuck: "Убрать с телефона"
        case let .onServer(items) where items.count > 1: "Удалить \(WrittenText.records(items.count))"
        case .onServer: "Удалить запись"
        }
    }
}

private extension LastPhrase.Deletion {
    var isFromPhone: Bool {
        if case .onServer = self { return false }
        return true
    }
}

/// The small pill beside the headline: `track`, at least 44 points to tap with 36 drawn; red words for what goes from the
/// phone.
private struct CardPillStyle: ButtonStyle {
    let destructive: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.bold))
            .foregroundStyle(destructive ? Color.red : PastelColor.ink.color)
            .lineLimit(1)
            .padding(.horizontal, 14)
            .frame(minHeight: 36)
            .background(PastelColor.track.color, in: Capsule())
            .padding(.vertical, 4)
            .contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.75 : 1)
            .scaleEffect(PressFeel.scale(pressed: configuration.isPressed, reduceMotion: reduceMotion))
            .animation(PressFeel.animation, value: configuration.isPressed)
            .fixedSize()
    }
}

/// What the card's headline says (#908): a single line is the headline itself; several — «Записал 2 записи», «Записал
/// 1 из 2», «Не записал», «Удалено» — with the lines under it. Pure, for the tests.
struct LastPhraseHeadline: Equatable {
    let kind: LastPhrase.Line.Kind
    let title: String
    let showsLines: Bool

    static func of(_ phrase: LastPhrase) -> LastPhraseHeadline {
        let lines = phrase.lines
        guard lines.count > 1 else {
            let line = lines.first
            return LastPhraseHeadline(kind: line?.kind ?? .sending, title: line?.text ?? LastPhrase.sendingText,
                                      showsLines: false)
        }
        let written = lines.filter { $0.kind == .written || $0.kind == .review }
        let review = written.contains { $0.kind == .review }
        if lines.allSatisfy({ $0.kind == .deleted }) {
            return LastPhraseHeadline(kind: .deleted, title: "Удалено", showsLines: true)
        }
        if written.isEmpty {
            return LastPhraseHeadline(kind: lines[0].kind, title: "Не записал", showsLines: true)
        }
        let records = WrittenText.records(written.count)
        let title = written.count == lines.count
            ? (review ? "Записал \(records), проверьте" : "Записал \(records)")
            : "Записал \(written.count) из \(lines.count)"
        return LastPhraseHeadline(kind: review ? .review : .written, title: title, showsLines: true)
    }

    /// A line under the headline: «Записал: » goes — the headline says it.
    static func lineText(_ line: LastPhrase.Line) -> String {
        let prefix = "\(WrittenText.title(needsReview: false)): "
        guard line.kind == .written, line.text.hasPrefix(prefix) else { return line.text }
        return String(line.text.dropFirst(prefix.count))
    }
}

/// The headline's sign in its circle: a spinner while the phrase goes, the check drawn in on `primary` once written —
/// the same view, so the change plays where the eye is (#908); the other outcomes pop in. Without motion — at once.
struct LastPhraseSign: View {
    let kind: LastPhrase.Line.Kind
    /// The check draws itself in; `false` — drawn already (earlier phrases).
    var animated = true

    static let size: CGFloat = 36

    var body: some View {
        let written = kind == .written
        ZStack {
            switch kind {
            case .sending:
                ProgressView()
                    .tint(PastelColor.ink.color)
                    .transition(.opacity)
            case .written:
                DrawnCheck(animated: animated)
                    .transition(.opacity)
            case .review:
                Image(systemName: "exclamationmark")
                    .foregroundStyle(.orange)
                    .transition(.scale(scale: 0.4).combined(with: .opacity))
            default:
                Image(systemName: LastPhraseLineView.systemImage(kind))
                    .id(String(describing: kind))
                    .transition(.scale(scale: 0.4).combined(with: .opacity))
            }
        }
        .font(.subheadline.weight(.bold))
        .foregroundStyle((written ? PastelColor.onPrimary : .ink).color)
        .frame(width: Self.size, height: Self.size)
        .background((written ? PastelColor.primary : .track).color, in: Circle())
        .motion(.snappy, value: kind)
        // The circle does not grow with the type: it is a sign, not text to read
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .accessibilityHidden(true)
    }
}

/// The check of «Записал», stroked from its short end to its long one.
private struct DrawnCheck: View {
    let animated: Bool
    @State private var drawn = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        CheckShape()
            .trim(from: 0, to: drawn || !animated || reduceMotion ? 1 : 0)
            .stroke(style: StrokeStyle(lineWidth: 2.6, lineCap: .round, lineJoin: .round))
            .frame(width: 14, height: 11)
            .onAppear {
                guard animated, !reduceMotion else { return }
                withAnimation(.easeOut(duration: 0.4).delay(0.1)) { drawn = true }
            }
    }
}

private struct CheckShape: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.minY + rect.height * 0.55))
        path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.38, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
        return path
    }
}

/// A line under the headline: a small sign, the text bold, the explanation muted, the chevron when it opens.
private struct LastPhraseLineView: View {
    let line: LastPhrase.Line
    let opens: Bool

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // At the accessibility sizes the explanation goes under the sign and the chevron gives the text its room
        let large = typeSize.isAccessibilitySize
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 10) {
                icon
                    .font(.caption.weight(.bold))
                    .foregroundStyle(PastelColor.muted.color)
                    .frame(width: LastPhraseSign.size)
                    .dynamicTypeSize(...DynamicTypeSize.xLarge)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(LastPhraseHeadline.lineText(line))
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle((line.kind == .deleted ? PastelColor.muted : .ink).color)
                        // A record deleted on the server is struck out; the phrase taken off the phone stays readable
                        .strikethrough(line.kind == .deleted && line.id != LastPhrase.removedLineId)
                        .fixedSize(horizontal: false, vertical: true)
                    if !large {
                        LastPhraseExplanation(explanation: line.explanation)
                    }
                }
                Spacer(minLength: 8)
                if opens, !large {
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(PastelColor.muted.color)
                        .accessibilityHidden(true)
                }
            }
            if large {
                LastPhraseExplanation(explanation: line.explanation)
            }
        }
        .padding(.vertical, 6)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private var icon: some View {
        if line.kind == .review {
            Image(systemName: "exclamationmark").foregroundStyle(.orange)
        } else {
            Image(systemName: Self.systemImage(line.kind))
        }
    }

    /// Plain signs: the headline's circle is `LastPhraseSign`'s.
    static func systemImage(_ kind: LastPhrase.Line.Kind) -> String {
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

/// «Что я предположил» under «Записал, проверьте», or the general words when no guesses were kept.
private struct LastPhraseExplanation: View {
    let explanation: LastPhrase.Line.Explanation?

    var body: some View {
        switch explanation {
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
                .fixedSize(horizontal: false, vertical: true)
        case nil:
            EmptyView()
        }
    }
}

/// An earlier phrase of this opening (#908): one quiet line over the card — its sign, its headline — so a run of
/// phrases reads as a chat without taking the field's room. A single written line still opens its record.
struct LastPhraseEarlierRow: View {
    let phrase: LastPhrase
    let open: (OpenTarget) -> Void

    var body: some View {
        let headline = LastPhraseHeadline.of(phrase)
        let target = phrase.lines.count == 1 ? phrase.lines.first?.opens : nil
        Button {
            if let target { open(target) }
        } label: {
            HStack(spacing: 10) {
                LastPhraseSign(kind: headline.kind, animated: false)
                    .scaleEffect(0.8)
                    .frame(width: 30, height: 30)
                Text(headline.title)
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(PastelColor.muted.color)
                    .lineLimit(2)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(PastelColor.card.color.opacity(0.6), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(target == nil)
        .accessibilityLabel("\(phrase.heard): \(headline.title)")
    }
}

/// A sign of a row on «Записать» (#652): in a circle of `track` as big as a category's circle on «Записи» (40 pt), so
/// the queue's rows stand in line with the records.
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
