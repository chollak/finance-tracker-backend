import SwiftUI

/// The bottom of «Записать» after the composer of the board «Главная» (#652): a pill field of `card` with its round send
/// button inside, and beside it the microphone — a `primary` circle of 56 points, the one control the thumb looks for.
/// Return sends and keeps the keyboard up.
struct CaptureComposer: View {
    @Binding var text: String
    var focused: FocusState<Bool>.Binding
    let voice: CaptureVoice
    let save: () -> Void
    let toggleVoice: () -> Void

    /// `h-button`: the field and the microphone.
    static let height: CGFloat = 56

    private var canSend: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: 8) {
            field
            MicrophoneButton(phase: voice.phase, problem: voice.problem, action: toggleVoice)
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
    }

    private var field: some View {
        HStack(spacing: 8) {
            TextField("Кофе 25к, такси 18к…", text: $text)
                .font(.body.weight(.medium))
                .foregroundStyle(PastelColor.ink.color)
                .focused(focused)
                .submitLabel(.send)
                .onSubmit(save)
                .padding(.vertical, 16)
            Button(action: save) {
                Image(systemName: "arrow.up")
                    .font(.body.weight(.bold))
                    .foregroundStyle((canSend ? PastelColor.onPrimary : .segOff).color)
                    .frame(width: 40, height: 40)
                    .background((canSend ? PastelColor.primary : .track).color, in: Circle())
            }
            .buttonStyle(.pressable)
            .disabled(!canSend)
            .padding(.vertical, 8)
            .accessibilityLabel("Записать")
        }
        .padding(.leading, 20)
        .padding(.trailing, 8)
        .frame(minHeight: Self.height)
        .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: Self.height / 2, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: Self.height / 2, style: .continuous))
        .onTapGesture { focused.wrappedValue = true }
    }
}

/// The microphone: `primary` with `on-primary` in every phase — the phase shows by its sign, not by colour: a microphone
/// to start, a square to finish, a spinner while the phrase is written, a crossed one when iOS refused it.
struct MicrophoneButton: View {
    let phase: VoiceCapture.Phase
    let problem: VoiceProblem?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            sign
                .font(.title2.weight(.semibold))
                .foregroundStyle(PastelColor.onPrimary.color)
                .frame(width: CaptureComposer.height, height: CaptureComposer.height)
                .background(PastelColor.primary.color, in: Circle())
                .contentTransition(.symbolEffect(.replace))
        }
        .buttonStyle(.pressable)
        // The circle does not grow with the type: it is the control, not text to read
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        // Off for VoiceOver only, «недоступно» after the name: the look and the taps stay as they are — they are the
        // way of recording, frozen until FT-217 (#198). `.disabled` on the button itself would grey the circle
        .accessibilityRepresentation {
            Button(MicrophoneButtonState.label(phase), action: action)
                .disabled(!MicrophoneButtonState.respondsToPress(phase))
        }
    }

    @ViewBuilder private var sign: some View {
        if MicrophoneButtonState.showsSpinner(phase) {
            ProgressView()
                .tint(PastelColor.onPrimary.color)
        } else {
            Image(systemName: MicrophoneButtonState.symbol(phase, problem: problem))
        }
    }
}

/// What the microphone button is for VoiceOver and the eye in each phase (#285, #652): its name says what a press does
/// (`VoiceCapture.toggle`) — it cancels a start, ends the phrase being heard, and does nothing once the phrase ends and
/// is written: VoiceOver hears the button off then.
enum MicrophoneButtonState {
    static func label(_ phase: VoiceCapture.Phase) -> String {
        switch phase {
        case .idle: "Сказать трату"
        case .starting: "Отменить"
        case .listening: "Закончить фразу"
        case .finishing, .saving: "Записываю…"
        }
    }

    static func respondsToPress(_ phase: VoiceCapture.Phase) -> Bool {
        switch phase {
        case .idle, .starting, .listening: true
        case .finishing, .saving: false
        }
    }

    /// The sign on the circle; a spinner instead while the phrase ends and is written (`showsSpinner`).
    static func symbol(_ phase: VoiceCapture.Phase, problem: VoiceProblem?) -> String {
        switch phase {
        case .idle: problem.map(refused) == true ? "mic.slash.fill" : "mic.fill"
        case .starting, .listening: "stop.fill"
        case .finishing, .saving: "ellipsis"
        }
    }

    static func showsSpinner(_ phase: VoiceCapture.Phase) -> Bool {
        phase == .finishing || phase == .saving
    }

    /// The microphone will not work until something changes on the phone.
    private static func refused(_ problem: VoiceProblem) -> Bool {
        switch problem {
        case .microphoneDenied, .recognitionDenied, .noMicrophone, .noRussianDictation: true
        default: false
        }
    }
}
