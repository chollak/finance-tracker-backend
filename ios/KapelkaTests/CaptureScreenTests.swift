import Testing
@testable import Kapelka

/// #652: the microphone shows its phase by its sign, not by colour alone, and the chip over the words says it.
@Suite("Записать: микрофон и шапка в «Пастели»")
struct CaptureScreenTests {
    @Test(
        "знак микрофона по фазе: микрофон, стоп, крутилка; перечёркнутый, когда iOS его не даёт",
        arguments: [
            (VoiceCapture.Phase.idle, VoiceProblem?.none, "mic.fill", false),
            (.idle, .nothingHeard, "mic.fill", false),
            (.idle, .microphoneDenied, "mic.slash.fill", false),
            (.idle, .recognitionDenied, "mic.slash.fill", false),
            (.idle, .noMicrophone, "mic.slash.fill", false),
            (.starting, nil, "stop.fill", false),
            (.listening, nil, "stop.fill", false),
            (.finishing, nil, "ellipsis", true),
            (.saving, nil, "ellipsis", true),
        ]
    )
    func microphoneSign(phase: VoiceCapture.Phase, problem: VoiceProblem?, symbol: String, spinner: Bool) {
        #expect(MicrophoneButtonState.symbol(phase, problem: problem) == symbol)
        #expect(MicrophoneButtonState.showsSpinner(phase) == spinner)
    }

    @Test("чип над словами: в покое нет, дальше — слово и знак у каждой фазы свои")
    func status() {
        #expect(CaptureVoiceHeader.status(.idle) == nil)
        let phases: [VoiceCapture.Phase] = [.starting, .listening, .finishing, .saving]
        let shown = phases.compactMap { CaptureVoiceHeader.status($0) }
        #expect(shown.map(\.text) == ["Включаю", "Слушаю", "Разбираю", "Записываю"])
        #expect(Set(shown.map(\.symbol)).count == phases.count)
    }

    @Test("крупные слова: подсказка в покое, «Слушаю…» до первого слова, дальше услышанное")
    func caption() {
        #expect(CaptureVoiceHeader.caption(.idle, transcript: "кофе") == CaptureVoiceHeader.prompt)
        #expect(CaptureVoiceHeader.caption(.starting, transcript: "") == "Включаю микрофон…")
        #expect(CaptureVoiceHeader.caption(.listening, transcript: "") == "Слушаю…")
        #expect(CaptureVoiceHeader.caption(.listening, transcript: "кофе 25") == "кофе 25")
        #expect(CaptureVoiceHeader.caption(.finishing, transcript: "") == CaptureVoiceHeader.prompt)
    }

    @Test("микрофон запрещён: подсказка зовёт в поле, а не к микрофону — над карточкой «Пока — текстом» (#655)")
    func captionWithoutMicrophone() {
        #expect(CaptureVoiceHeader.caption(.idle, transcript: "", problem: .microphoneDenied) == CaptureVoiceHeader.typedPrompt)
        #expect(CaptureVoiceHeader.caption(.idle, transcript: "", problem: nil) == CaptureVoiceHeader.prompt)
    }

    @Test("«Отправить сейчас» в списке: что-то ждёт, карточка его не даёт, настроено и токен не отклонён")
    func listSendNow() {
        let waiting = CaptureRow(id: .init(), kind: .waiting, status: "Ждёт", text: "кофе", reason: nil)
        let refused = CaptureRow(id: .init(), kind: .error, status: "Ошибка", text: "кофе", reason: nil)
        #expect(CaptureRow.listOffersSendNow([waiting], cardOffers: false, configured: true, tokenRefused: false))
        #expect(!CaptureRow.listOffersSendNow([refused], cardOffers: false, configured: true, tokenRefused: false))
        #expect(!CaptureRow.listOffersSendNow([waiting], cardOffers: true, configured: true, tokenRefused: false))
        #expect(!CaptureRow.listOffersSendNow([waiting], cardOffers: false, configured: false, tokenRefused: false))
        #expect(!CaptureRow.listOffersSendNow([waiting], cardOffers: false, configured: true, tokenRefused: true))
    }
}
