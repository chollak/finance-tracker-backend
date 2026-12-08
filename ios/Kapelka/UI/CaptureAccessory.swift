import SwiftUI

/// The field «Записать…» with its microphone over the tab bar, on every tab (#655, `ios/UX.md` «Скорость действий»):
/// the bottom accessory of iOS 26's `TabView`, as the mini-player of Music — the system draws its glass, so the view
/// paints no background of its own. A tap on the field opens the capture sheet with the keyboard; the microphone starts
/// listening and opens the sheet, whose top shows the words. While the microphone works the field says what it does,
/// and the microphone ends the phrase.
struct CaptureAccessory: View {
    let voice: VoiceCapture
    let openField: () -> Void
    let toggleVoice: () -> Void

    /// Only this view follows the microphone: the tabs around it are not drawn again with each phase.
    var body: some View {
        CaptureAccessoryField(phase: voice.phase, problem: voice.problem, openField: openField, toggleVoice: toggleVoice)
    }

    /// «Записать…» at rest; what the microphone does while it works.
    static func caption(_ phase: VoiceCapture.Phase) -> String {
        switch phase {
        case .idle: "Записать…"
        case .starting: "Включаю микрофон…"
        case .listening: "Слушаю…"
        case .finishing, .saving: "Записываю…"
        }
    }
}

/// The field and the microphone of `CaptureAccessory` from the values they show — the screenshots draw it as is.
struct CaptureAccessoryField: View {
    let phase: VoiceCapture.Phase
    var problem: VoiceProblem?
    let openField: () -> Void
    let toggleVoice: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Button(action: openField) {
                HStack(spacing: 10) {
                    Image(systemName: phase == .idle ? "square.and.pencil" : "waveform")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(PastelColor.muted.color)
                        .accessibilityHidden(true)
                    Text(CaptureAccessory.caption(phase))
                        .font(.body.weight(.medium))
                        .foregroundStyle((phase == .idle ? PastelColor.muted : .ink).color)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                }
                .padding(.leading, 16)
                .frame(maxHeight: .infinity)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(phase == .idle ? "Записать трату" : CaptureAccessory.caption(phase))
            .accessibilityHint("Открыть запись с клавиатурой")
            Button(action: toggleVoice) {
                Image(systemName: MicrophoneButtonState.symbol(phase, problem: problem))
                    .font(.body.weight(.semibold))
                    .foregroundStyle(PastelColor.ink.color)
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
                    .contentTransition(.symbolEffect(.replace))
            }
            .buttonStyle(.pressable)
            .padding(.trailing, 4)
            .accessibilityLabel(MicrophoneButtonState.label(phase))
        }
        // The accessory's height is the system's: the type grows, the bar does not
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }
}

extension View {
    /// The field over the tab bar: the bottom accessory on iOS 26. The tab bar is never minimised (UI/UX audit 2026-12,
    /// P1): minimised on scrolling down as in Music, it stayed a lone icon on every tab and «Записи» and «Аналитика»
    /// went unfound.
    /// Before iOS 26 there is no accessory — each tab has the field at its bottom (`captureAccessoryBeforeIOS26`).
    @ViewBuilder
    func captureAccessory(@ViewBuilder _ accessory: () -> some View) -> some View {
        if #available(iOS 26.0, *) {
            tabViewBottomAccessory(content: accessory)
                .tabBarMinimizeBehavior(.never)
        } else {
            self
        }
    }

    /// The same field at the bottom of a tab, for iOS before 26: a capsule of the system's bar material.
    @ViewBuilder
    func captureAccessoryBeforeIOS26(@ViewBuilder _ accessory: () -> some View) -> some View {
        if #available(iOS 26.0, *) {
            self
        } else {
            safeAreaInset(edge: .bottom, spacing: 0) {
                accessory()
                    .frame(height: 48)
                    .background(.bar, in: Capsule())
                    .padding(.horizontal, 16)
                    .padding(.bottom, 8)
            }
        }
    }
}
