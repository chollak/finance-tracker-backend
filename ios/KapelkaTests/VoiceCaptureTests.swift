import Foundation
import Testing
@testable import Kapelka

/// Phrases the voice handed over, in order.
@MainActor
final class Phrases {
    private(set) var all: [String] = []

    func add(_ phrase: String) {
        all.append(phrase)
    }
}

@MainActor
@Suite("Голос")
struct VoiceCaptureTests {
    private func makeVoice(
        _ speech: FakeSpeech,
        pause: Duration = .milliseconds(150),
        silenceAtStart: Duration = .seconds(5),
        submit: @escaping @MainActor (String) async throws -> Void = { _ in }
    ) -> VoiceCapture {
        VoiceCapture(system: speech, listener: speech, pause: pause, silenceAtStart: silenceAtStart, submit: submit)
    }

    @Test("пауза после слов — фраза ложится в очередь, без нажатий")
    func pauseEndsPhrase() async throws {
        let harness = try QueueHarness(settings: TestSettings(configured: false))
        let queue = harness.makeQueue()
        let speech = FakeSpeech()
        let voice = makeVoice(speech) { try await queue.add($0) }

        voice.start()
        #expect(await eventually { await speech.isListening })
        speech.hear("кофе")
        speech.hear("кофе 25 тысяч")

        #expect(try await eventually { try harness.store.load().captures.map(\.text) == ["кофе 25 тысяч"] })
        #expect(speech.finishes == 1)
        #expect(voice.phase == .idle)
        #expect(voice.problem == nil)
    }

    @Test("после паузы распознавание присылает пустой текст — фраза не стирается и уходит в очередь")
    func emptyResultAfterPauseKeepsPhrase() async throws {
        let speech = FakeSpeech()
        let phrases = Phrases()
        let voice = makeVoice(speech, submit: phrases.add)

        voice.start()
        #expect(await eventually { await speech.isListening })
        speech.hear("кофе 25 тысяч")
        speech.hear("")

        #expect(await eventually { await phrases.all == ["кофе 25 тысяч"] })
        #expect(voice.problem == nil)
        #expect(voice.transcript == "кофе 25 тысяч")
    }

    @Test("последний ответ распознавания после «стоп» пустой — фраза всё равно записана")
    func emptyFinalResultKeepsPhrase() async throws {
        let speech = FakeSpeech()
        speech.lastWordsOnFinish = ""
        let phrases = Phrases()
        let voice = makeVoice(speech, pause: .seconds(30), submit: phrases.add)

        voice.start()
        #expect(await eventually { await speech.isListening })
        speech.hear("такси 18 тысяч")
        #expect(await eventually { await voice.transcript == "такси 18 тысяч" })
        voice.toggle()

        #expect(await eventually { await phrases.all == ["такси 18 тысяч"] })
    }

    @Test("пока говорят, фраза не уходит: пауза считается от последних слов")
    func pauseCountsFromLastWords() async throws {
        let speech = FakeSpeech()
        let phrases = Phrases()
        let timer = ManualTimer()
        let voice = VoiceCapture(system: speech, listener: speech, wait: timer.onMain, submit: phrases.add)

        voice.start()
        #expect(await eventually { await speech.isListening })
        speech.hear("обед")
        #expect(await eventually { await voice.transcript == "обед" })
        speech.hear("обед 60")
        #expect(await eventually { await voice.transcript == "обед 60" })
        // The silence at the start and a pause after each of the two phrases: the waits start in a task of their own,
        // so the count is awaited, not read (#340)
        let beforeLastWords = 3
        #expect(await eventually { timer.durations.count == beforeLastWords })
        speech.hear("обед 60 тысяч")
        #expect(await eventually { await voice.transcript == "обед 60 тысяч" })
        #expect(await eventually { timer.durations.count == beforeLastWords + 1 })

        // The pause since the earlier words is over, not the one since the last words
        for _ in 0..<beforeLastWords {
            timer.fireOldest()
        }
        #expect(await eventually { timer.returned == beforeLastWords })
        #expect(speech.finishes == 0)
        #expect(voice.phase == .listening)
        #expect(timer.durations.last == VoiceCapture.pause)

        timer.fire()
        #expect(await eventually { await phrases.all == ["обед 60 тысяч"] })
        #expect(speech.finishes == 1)
    }

    @Test("нажатие заканчивает фразу сразу, не дожидаясь паузы")
    func tapEndsPhrase() async throws {
        let speech = FakeSpeech()
        let phrases = Phrases()
        let voice = makeVoice(speech, pause: .seconds(30), submit: phrases.add)

        voice.toggle()
        #expect(await eventually { await speech.isListening })
        speech.hear("такси 18 тысяч")
        #expect(await eventually { await voice.transcript == "такси 18 тысяч" })
        voice.toggle()

        #expect(await eventually { await phrases.all == ["такси 18 тысяч"] })
        #expect(speech.finishes == 1)
    }

    @Test("отмена — ничего не записано")
    func cancelWritesNothing() async throws {
        let speech = FakeSpeech()
        let phrases = Phrases()
        let voice = makeVoice(speech, submit: phrases.add)

        voice.start()
        #expect(await eventually { await speech.isListening })
        speech.hear("кофе 250 тысяч")
        voice.cancel()

        // The listening is over: a phrase it wrote would have gone before this
        #expect(await eventually { await voice.phase == .idle })
        #expect(phrases.all.isEmpty)
        #expect(voice.problem == nil)
    }

    @Test("ничего не сказал — «не расслышал», ничего не записано")
    func nothingHeard() async throws {
        let speech = FakeSpeech()
        let phrases = Phrases()
        let voice = makeVoice(speech, silenceAtStart: .milliseconds(150), submit: phrases.add)

        voice.start()

        #expect(await eventually { await voice.problem == .nothingHeard })
        #expect(voice.phase == .idle)
        #expect(phrases.all.isEmpty)
        #expect(VoiceProblem.nothingHeard.needsKeyboard == false)
    }

    @Test("распознавание оборвалось (звонок, Siri, наушники) — услышанное записано")
    func recognitionBrokeOffWritesHeard() async throws {
        let speech = FakeSpeech()
        let phrases = Phrases()
        let voice = makeVoice(speech, pause: .seconds(30), submit: phrases.add)

        voice.start()
        #expect(await eventually { await speech.isListening })
        speech.hear("кофе 25 тысяч")
        #expect(await eventually { await voice.transcript == "кофе 25 тысяч" })
        speech.fail()

        #expect(await eventually { await phrases.all == ["кофе 25 тысяч"] })
        #expect(voice.problem == nil)
    }

    @Test("распознавание оборвалось, ничего не услышано — сообщение и клавиатура")
    func recognitionBrokeOffSilent() async throws {
        let speech = FakeSpeech()
        let phrases = Phrases()
        let voice = makeVoice(speech, submit: phrases.add)

        voice.start()
        #expect(await eventually { await speech.isListening })
        speech.fail()

        #expect(await eventually { await voice.problem == .failed })
        #expect(phrases.all.isEmpty)
        #expect(VoiceProblem.failed.needsKeyboard)
    }

    @Test("телефон заблокировали или ушли «Домой», пока слушали, — услышанное записано")
    func leavingWritesHeard() async throws {
        let speech = FakeSpeech()
        let phrases = Phrases()
        let voice = makeVoice(speech, pause: .seconds(30), submit: phrases.add)

        voice.start()
        #expect(await eventually { await speech.isListening })
        speech.hear("такси 18 тысяч")
        #expect(await eventually { await voice.transcript == "такси 18 тысяч" })
        await voice.wrapUp()

        #expect(phrases.all == ["такси 18 тысяч"])
        #expect(voice.phase == .idle)
        #expect(speech.finishes == 1)
    }

    @Test("ушли, ничего не сказав, — ничего не записано и без сообщения")
    func leavingSilentWritesNothing() async throws {
        let speech = FakeSpeech()
        let phrases = Phrases()
        let voice = makeVoice(speech, submit: phrases.add)

        voice.start()
        #expect(await eventually { await speech.isListening })
        await voice.wrapUp()

        #expect(phrases.all.isEmpty)
        #expect(voice.phase == .idle)
        #expect(voice.problem == nil)
    }

    @Test("ушли, пока фраза дописывается, — она дописывается до конца")
    func leavingWhileSavingFinishes() async throws {
        let speech = FakeSpeech()
        let gate = Gate()
        let phrases = Phrases()
        let voice = makeVoice(speech) { phrase in
            try await gate.wait()
            phrases.add(phrase)
        }

        voice.start()
        #expect(await eventually { await speech.isListening })
        speech.hear("обед 60 тысяч")
        voice.toggle()
        #expect(await eventually { await voice.phase == .saving })
        let leaving = Task { await voice.wrapUp() }
        gate.open()
        await leaving.value

        #expect(phrases.all == ["обед 60 тысяч"])
        #expect(voice.phase == .idle)
    }

    @Test("второе нажатие Action Button во время записи заканчивает фразу, как кнопка в приложении")
    func secondCommandEndsPhrase() async throws {
        let speech = FakeSpeech()
        let phrases = Phrases()
        let voice = makeVoice(speech, pause: .seconds(30), submit: phrases.add)
        let request = ListenRequest()

        request.ask()
        if request.take() { voice.commandPressed() }
        #expect(await eventually { await speech.isListening })
        speech.hear("кофе 25 тысяч")
        #expect(await eventually { await voice.transcript == "кофе 25 тысяч" })
        request.ask()
        if request.take() { voice.commandPressed() }

        #expect(await eventually { await phrases.all == ["кофе 25 тысяч"] })
        #expect(speech.starts == 1)
    }

    @Test(
        "микрофон или распознавание запрещены — сообщение и клавиатура, iOS второй раз не спрашивают",
        arguments: [
            (Permission.denied, Permission.granted, VoiceProblem.microphoneDenied),
            (.granted, .denied, .recognitionDenied),
        ]
    )
    func deniedPermission(microphone: Permission, recognition: Permission, problem: VoiceProblem) async {
        let speech = FakeSpeech()
        speech.microphoneState = microphone
        speech.recognitionState = recognition
        let voice = makeVoice(speech)

        voice.start()

        #expect(await eventually { await voice.problem == problem })
        #expect(speech.microphoneRequests == 0)
        #expect(speech.recognitionRequests == 0)
        #expect(speech.starts == 0)
        #expect(problem.needsKeyboard)
        #expect(problem.opensSettings)
    }

    @Test("разрешения спрашиваются один раз: второй запуск идёт без вопросов")
    func asksOnce() async {
        let speech = FakeSpeech()
        speech.microphoneState = .notAsked
        speech.recognitionState = .notAsked
        let voice = makeVoice(speech)

        voice.start()
        #expect(await eventually { await speech.isListening })
        voice.cancel()
        #expect(await eventually { await voice.phase == .idle })
        voice.start()
        #expect(await eventually { await speech.isListening })

        #expect(speech.microphoneRequests == 1)
        #expect(speech.recognitionRequests == 1)
        #expect(speech.starts == 2)
    }

    @Test("в первый раз отказали — сообщение и клавиатура, слушать не начинает")
    func refusedInDialog() async {
        let speech = FakeSpeech()
        speech.microphoneState = .notAsked
        speech.answer = .denied
        let voice = makeVoice(speech)

        voice.start()

        #expect(await eventually { await voice.problem == .microphoneDenied })
        #expect(speech.starts == 0)
    }

    @Test(
        "русского распознавания на телефоне нет — сообщение и клавиатура",
        arguments: [
            (RussianRecognition.networkOnly, VoiceProblem.noRussianDictation),
            (.unavailable, .unavailable),
            (.missing, .unavailable),
        ]
    )
    func noRussianOnPhone(state: RussianRecognition, problem: VoiceProblem) async {
        let speech = FakeSpeech()
        speech.russianState = state
        let voice = makeVoice(speech)

        voice.start()

        #expect(await eventually { await voice.problem == problem })
        #expect(speech.starts == 0)
        #expect(problem.needsKeyboard)
        #expect(problem.opensSettings == false)
    }

    @Test("микрофон не включился — сообщение и клавиатура")
    func microphoneDidNotStart() async {
        let speech = FakeSpeech()
        speech.startFails = true
        let voice = makeVoice(speech)

        voice.start()

        #expect(await eventually { await voice.problem == .failed })
        #expect(voice.phase == .idle)
    }

    @Test("микрофона нет (или симулятор) — «микрофон недоступен» и клавиатура, без падения")
    func noMicrophone() async {
        let speech = FakeSpeech()
        speech.startFails = true
        speech.startError = ListeningError.noMicrophone
        let voice = makeVoice(speech)

        voice.start()

        #expect(await eventually { await voice.problem == .noMicrophone })
        #expect(voice.phase == .idle)
        #expect(VoiceProblem.noMicrophone.needsKeyboard)
        #expect(VoiceProblem.noMicrophone.message == "Микрофон недоступен — напишите текстом")
    }

    @Test("фраза не сохранилась на телефоне — сообщение, фраза остаётся на экране")
    func notSaved() async throws {
        let speech = FakeSpeech()
        let voice = makeVoice(speech) { _ in throw QueueError.unavailable }

        voice.start()
        #expect(await eventually { await speech.isListening })
        speech.hear("кофе 25 тысяч")

        #expect(await eventually { await voice.problem == .notSaved })
        #expect(voice.transcript == "кофе 25 тысяч")
    }

    @Test("отмена, пока iOS ещё спрашивает разрешение, — слушать не начинает")
    func cancelWhileAsking() async {
        let speech = FakeSpeech()
        speech.microphoneState = .notAsked
        speech.holdsDialog = true
        let voice = makeVoice(speech)

        voice.start()
        #expect(await eventually { await speech.microphoneRequests == 1 })
        voice.toggle()
        speech.answerDialog()

        #expect(await eventually { await voice.phase == .idle })
        #expect(speech.starts == 0)
        #expect(voice.problem == nil)
    }

    @Test("«Отмена», пока фраза уже пишется на телефон, ничего не ломает: фраза записана и видна")
    func cancelWhileSaving() async throws {
        let speech = FakeSpeech()
        let gate = Gate()
        let phrases = Phrases()
        let voice = makeVoice(speech) { phrase in
            try await gate.wait()
            phrases.add(phrase)
        }

        voice.start()
        #expect(await eventually { await speech.isListening })
        speech.hear("кофе 25 тысяч")
        voice.toggle()
        #expect(await eventually { await voice.phase == .saving })
        voice.cancel()
        gate.open()

        #expect(await eventually { await phrases.all == ["кофе 25 тысяч"] })
        #expect(voice.transcript == "кофе 25 тысяч")
        #expect(speech.cancels == 0)
    }

    @Test("та же ошибка второй раз подряд — снова сообщение (и клавиатура)")
    func sameProblemAgainIsReported() async {
        let speech = FakeSpeech()
        speech.startFails = true
        let voice = makeVoice(speech)

        voice.start()
        #expect(await eventually { await voice.problemCount == 1 })
        voice.start()

        #expect(await eventually { await voice.problemCount == 2 })
        #expect(voice.problem == .failed)
    }

    @Test("нажатие Action Button — одно прослушивание: просьба берётся один раз")
    func listenRequestTakenOnce() {
        let request = ListenRequest()
        #expect(request.take() == false)

        request.ask()
        request.ask()

        #expect(request.take())
        #expect(request.take() == false)
    }

    @Test("сообщения — по-русски, у «скачайте диктовку» путь в Настройках")
    func messages() {
        #expect(VoiceProblem.noRussianDictation.message.contains("русскую диктовку"))
        #expect(VoiceProblem.microphoneDenied.message.contains("Микрофон"))
        #expect(VoiceProblem.nothingHeard.message == "Не расслышал — скажите ещё раз или напишите")
    }

    @Test(
        "сообщения на «вы», как у бота (#312)",
        arguments: [
            (VoiceProblem.noRussianDictation,
             "Скачайте русскую диктовку: Настройки → Основные → Клавиатура — включите «Диктовку» и добавьте клавиатуру "
                + "«Русская». Пока — текстом"),
            (.unavailable, "Распознавание речи сейчас недоступно — напишите текстом"),
            (.noMicrophone, "Микрофон недоступен — напишите текстом"),
            (.nothingHeard, "Не расслышал — скажите ещё раз или напишите"),
            (.failed, "Распознавание прервалось — напишите текстом"),
            (.notSaved, "Не сохранилось на телефоне — запишите текстом ещё раз"),
        ]
    )
    func formalMessages(problem: VoiceProblem, expected: String) {
        #expect(problem.message == expected)
    }
}
