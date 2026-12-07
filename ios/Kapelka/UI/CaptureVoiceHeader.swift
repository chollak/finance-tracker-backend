import SwiftUI

/// The top of «Записать» after the board «Голосовой ввод» (#652): while the microphone works, what it does in a chip with
/// its sign and «Отмена» beside it; under them what it hears in large type — the prompt, muted, when nothing yet.
struct CaptureVoiceHeader: View {
    let voice: CaptureVoice
    let cancel: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let status = Self.status(voice.phase) {
                HStack(spacing: 8) {
                    Label {
                        Text(status.text)
                    } icon: {
                        Image(systemName: status.symbol)
                            .symbolEffect(.variableColor.iterative, isActive: voice.phase == .listening && !reduceMotion)
                    }
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .padding(.horizontal, 14)
                    .frame(minHeight: 36)
                    .background(PastelColor.card.color, in: Capsule())
                    Spacer(minLength: 8)
                    if voice.phase != .saving {
                        Button("Отмена", action: cancel)
                            .buttonStyle(.pastelSecondary)
                    }
                }
            }
            let caption = Self.caption(voice.phase, transcript: voice.transcript(), problem: voice.problem)
            Text(caption)
                .font(.title2.weight(.bold))
                .foregroundStyle((Self.prompts.contains(caption) ? PastelColor.muted : .ink).color)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
            if voice.phase == .idle {
                Text("Можно несколько сразу, с датой и счётом")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
            }
        }
        .padding(.vertical, 8)
        .animation(.snappy, value: voice.phase)
    }

    /// The words while listening; once the phrase is written the card says «„фраза“», and the prompt is back. When
    /// voice will not work now — the card under it says «Пока — текстом» — the prompt asks for the field, not the
    /// microphone (review of PR #661).
    static func caption(_ phase: VoiceCapture.Phase, transcript: String, problem: VoiceProblem? = nil) -> String {
        let rest = problem?.needsKeyboard == true ? typedPrompt : prompt
        switch phase {
        case .starting: return "Включаю микрофон…"
        case .listening where transcript.isEmpty: return "Слушаю…"
        case .idle: return rest
        default: return transcript.isEmpty ? rest : transcript
        }
    }

    // For the field and the microphone both: the sheet opens with the keyboard, the microphone is beside it (UI/UX
    // audit 2026-12)
    static let prompt = "Напишите или скажите: «кофе 25 тысяч»"
    static let typedPrompt = "Напишите в поле ниже: «кофе 25 тысяч»"
    private static let prompts: Set<String> = [prompt, typedPrompt]

    /// The chip over the words: what the microphone does, in words and a sign — not by colour alone. None at rest.
    static func status(_ phase: VoiceCapture.Phase) -> (text: String, symbol: String)? {
        switch phase {
        case .idle: nil
        case .starting: ("Включаю", "mic")
        case .listening: ("Слушаю", "waveform")
        case .finishing: ("Разбираю", "text.bubble")
        case .saving: ("Записываю", "square.and.arrow.down")
        }
    }
}

/// Why the microphone did not start or ended without a record (boards «Нет доступа к микрофону», «Ничего не
/// расслышал»): a card with the reason, and the app's Settings when only they change it.
struct CaptureProblemView: View {
    let problem: VoiceProblem
    let openSettings: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: problem.opensSettings ? "mic.slash" : "exclamationmark.bubble")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(PastelColor.ink.color)
                    .frame(width: 40, height: 40)
                    .background(PastelColor.track.color, in: Circle())
                    .dynamicTypeSize(...DynamicTypeSize.xLarge)
                    .accessibilityHidden(true)
                Text(problem.message)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(PastelColor.ink.color)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if problem.opensSettings {
                Button("Открыть Настройки", action: openSettings)
                    .buttonStyle(.pastelSecondary)
            }
        }
        .padding(.vertical, 8)
    }
}
