import Foundation
import Testing
@testable import Kapelka

/// What changed since the queue last reported, read at the end of each pass (FT-251): the haptic on screen and the
/// notices in the background (FT-253) are built on it. One event per kind, however many records the pass sent.
@Suite("События очереди")
struct QueueEventsTests {
    private static let at = Date(timeIntervalSince1970: 1_793_266_325)

    private func pending(_ text: String = "кофе 25к", attempts: Int = 0, id: UUID = UUID()) -> Capture {
        var capture = Capture(clientId: id, text: text, capturedAt: Self.at, timeZoneIdentifier: "Asia/Tashkent")
        capture.attempts = attempts
        return capture
    }

    private func sent(_ capture: Capture, body: String) throws -> Capture {
        var next = capture
        next.state = .sent
        next.attempts += 1
        next.reply = try CaptureReplyBodies.reply(body)
        return next
    }

    private func rejected(_ capture: Capture) -> Capture {
        var next = capture
        next.state = .rejected
        next.attempts += 1
        next.rejection = "Text is too long (maximum 2000 characters)"
        return next
    }

    private func triedAgain(_ capture: Capture) -> Capture {
        var next = capture
        next.attempts += 1
        return next
    }

    private func state(_ captures: [Capture], tokenRefused: Bool = false) -> QueueState {
        var state = QueueState()
        state.captures = captures
        state.tokenRefused = tokenRefused
        return state
    }

    // MARK: Each transition

    @Test("сервер записал — «записал» с этой записью")
    func wrote() throws {
        let phrase = pending()
        let written = try sent(phrase, body: CaptureReplyBodies.coffee)

        #expect(QueueEvents.between(state([phrase]), state([written])) == [.wrote([written])])
    }

    @Test("записал, но «проверьте» — тоже «записал», «проверьте» читается по записям")
    func wroteNeedsReview() throws {
        let phrase = pending("кофе 25к и наушники 55$")
        let written = try sent(phrase, body: CaptureReplyBodies.coffeeAndHeadphones)

        #expect(QueueEvents.between(state([phrase]), state([written])) == [.wrote([written])])
        #expect(QueueEvents.needsReview(written))
        #expect(!QueueEvents.needsReview(try sent(phrase, body: CaptureReplyBodies.coffee)))
    }

    @Test("оплата Apple Pay, которую сервер записал, — «записал»")
    func paymentWrote() throws {
        let payment = Capture(
            clientId: UUID(), text: "", capturedAt: Self.at, timeZoneIdentifier: "Asia/Tashkent",
            payment: Payment(walletAmount: "25 000,00 UZS", amount: "25000.00", currency: "UZS", merchant: "KORZINKA 24", card: "TBC")
        )
        let written = try sent(payment, body: CaptureReplyBodies.paymentFromDocs)

        #expect(QueueEvents.between(state([payment]), state([written])) == [.wrote([written])])
    }

    @Test("«Не нашёл операцию» — своё событие, не «записал»")
    func noOperation() throws {
        let phrase = pending("привет")
        let answered = try sent(phrase, body: ServerReply.saved(status: "no_transaction", title: "Не нашёл операцию"))

        #expect(QueueEvents.between(state([phrase]), state([answered])) == [.noOperation([answered])])
    }

    @Test("отказ 400 — «не записал»")
    func rejectedByServer() {
        let phrase = pending()
        let refused = rejected(phrase)

        #expect(QueueEvents.between(state([phrase]), state([refused])) == [.rejected([refused])])
    }

    @Test("новая фраза, первая попытка кончилась «позже», — запись ждёт в очереди")
    func firstAttemptQueued() {
        let waiting = triedAgain(pending())

        #expect(QueueEvents.between(state([]), state([waiting])) == [.queued([waiting])])
    }

    @Test("новая фраза, до которой проход не дошёл (старая не ушла, пауза 429), — тоже «в очереди»")
    func notReachedQueued() {
        let older = pending("кофе 25к", attempts: 1)
        let added = pending("такси 18к")

        let events = QueueEvents.between(state([older]), state([triedAgain(older), added]))

        #expect(events == [.queued([added])])
    }

    @Test("о ждущей уже сказали — её неудачные попытки не новость")
    func knownWaitingIsNoNews() {
        let never = pending()
        let once = pending(attempts: 1)

        #expect(QueueEvents.between(state([never, once]), state([triedAgain(never), triedAgain(once)])).isEmpty)
    }

    @Test("токен не принят — одно событие, запись не считается ждущей")
    func tokenRefused() {
        let phrase = pending()

        let events = QueueEvents.between(state([]), state([triedAgain(phrase)], tokenRefused: true))

        #expect(events == [.tokenRefused])
    }

    @Test("пока токен не принят, новая фраза — снова «токен», а не «в очереди»")
    func newPhraseWhileRefused() {
        let refused = pending(attempts: 1)

        let events = QueueEvents.between(
            state([refused], tokenRefused: true),
            state([refused, pending("такси 18к")], tokenRefused: true)
        )

        #expect(events == [.tokenRefused])
    }

    @Test("новые настройки, и токен снова не принят — «токен», хотя в прошлом отчёте он тоже был не принят")
    func refusedAgainAfterSettings() {
        let refused = pending(attempts: 1)

        let events = QueueEvents.between(
            state([refused], tokenRefused: true),
            state([triedAgain(refused)], tokenRefused: true)
        )

        #expect(events == [.tokenRefused])
    }

    @Test("токен уже был не принят, ничего нового — события нет")
    func tokenRefusedAlready() {
        let phrase = pending(attempts: 1)

        #expect(QueueEvents.between(state([phrase], tokenRefused: true), state([phrase], tokenRefused: true)).isEmpty)
    }

    // MARK: A batch

    @Test("пачка: три записи за проход — одно событие «записал» с тремя")
    func batchIsOneEvent() throws {
        let phrases = [pending("кофе 25к"), pending("такси 18к"), pending("обед 60к")]
        let written = try phrases.map { try sent($0, body: CaptureReplyBodies.coffee) }

        #expect(QueueEvents.between(state(phrases), state(written)) == [.wrote(written)])
    }

    @Test("команда, на которую ответил ассистент, — не «не нашёл операцию» и не «записал» (#896)")
    func assistantAnswered() throws {
        let phrase = pending("удали вчерашнее такси")
        let answered = try sent(phrase, body: CaptureReplyBodies.deleteTaxiCommand)

        #expect(QueueEvents.between(state([phrase]), state([answered])) == [])
    }

    @Test("пачка с разными исходами — по событию на вид, в порядке записей")
    func mixedBatch() throws {
        let coffee = pending("кофе 25к")
        let hello = pending("привет")
        let long = pending("длинная фраза")
        let taxi = pending("такси 18к")
        let before = state([coffee, hello, long])
        let wroteCoffee = try sent(coffee, body: CaptureReplyBodies.coffee)
        let notFound = try sent(hello, body: ServerReply.saved(status: "no_transaction"))
        let refused = rejected(long)
        let waiting = triedAgain(taxi)

        let events = QueueEvents.between(before, state([wroteCoffee, notFound, refused, waiting]))

        #expect(events == [.wrote([wroteCoffee]), .noOperation([notFound]), .rejected([refused]), .queued([waiting])])
    }

    // MARK: Not news

    @Test("ничего не отправлялось — событий нет")
    func nothingSent() throws {
        let written = try sent(pending(), body: CaptureReplyBodies.coffee)
        let waiting = pending(attempts: 2)
        let same = state([written, waiting])

        #expect(QueueEvents.between(same, same).isEmpty)
    }

    @Test("фраза, добавленная и отправленная за проход, — «записал»")
    func addedDuringPass() throws {
        let earlier = try sent(pending("такси 18к"), body: CaptureReplyBodies.coffee)
        let added = try sent(pending("кофе 25к"), body: CaptureReplyBodies.coffee)

        #expect(QueueEvents.between(state([earlier]), state([earlier, added])) == [.wrote([added])])
    }

    @Test("оплата, отклонённая на телефоне, — не ответ сервера")
    func localRefusalIsNoNews() {
        var localRefusal = Capture(
            clientId: UUID(), text: "", capturedAt: Self.at, timeZoneIdentifier: "Asia/Tashkent",
            payment: Payment(walletAmount: "5,00 EUR", amount: nil, currency: "EUR", merchant: "EVOS", card: "TBC")
        )
        localRefusal.state = .rejected
        localRefusal.rejection = "Другая валюта"

        #expect(QueueEvents.between(state([]), state([localRefusal])).isEmpty)
    }

    @Test("удалённая и убранная записи — не новость")
    func removedIsNoNews() throws {
        let waiting = pending()
        let notFound = try sent(pending("привет"), body: ServerReply.saved(status: "no_transaction"))

        #expect(QueueEvents.between(state([waiting, notFound]), state([])).isEmpty)
    }

    // MARK: Decided by the data (FT-255 review)

    @Test("повтор после удаления всех записей — не «записал» и не «не нашёл»")
    func repeatAfterDeletion() throws {
        let phrase = pending("кофе 45", attempts: 1)
        let answered = try sent(phrase, body: CaptureReplyBodies.coffeeRepeated)

        #expect(QueueEvents.between(state([phrase]), state([answered])).isEmpty)
    }

    @Test("повтор, где удалена одна запись из двух, — «записал», удалённая не считается")
    func repeatWithOneDeleted() throws {
        let phrase = pending("хлеб 5к и бензин 200к картой", attempts: 1)
        let answered = try sent(phrase, body: CaptureReplyBodies.breadAndPetrolRepeatedAfterDeletion)

        #expect(QueueEvents.between(state([phrase]), state([answered])) == [.wrote([answered])])
        #expect(answered.reply?.liveRecords.map(\.description) == ["хлеб"])
    }

    @Test("repeated с полным ответом (повтор во время первой записи) — решают данные, а не флаг")
    func repeatedWithFullAnswer() throws {
        let body = CaptureReplyBodies.coffeeAndHeadphones.replacingOccurrences(
            of: #""review":{"reasons":["transaction_needs_review"]}"#,
            with: #""review":{"reasons":["transaction_needs_review"]},"repeated":true"#
        )
        let phrase = pending("кофе 25к и наушники 55$")
        let answered = try sent(phrase, body: body)

        #expect(answered.reply?.repeated == true)
        #expect(QueueEvents.between(state([phrase]), state([answered])) == [.wrote([answered])])
        #expect(QueueEvents.needsReview(answered))
    }

    @Test("ответ без записей (сервер до FT-255) — по статусу")
    func answerWithoutRecords() throws {
        let phrase = pending()
        let saved = try sent(phrase, body: ServerReply.saved())
        let unsure = try sent(phrase, body: ServerReply.saved(status: "needs_review"))

        #expect(QueueEvents.between(state([phrase]), state([saved])) == [.wrote([saved])])
        #expect(!QueueEvents.needsReview(saved))
        #expect(QueueEvents.needsReview(unsure))
    }

    @Test("перевод фразой и правка ассистента — копия подтягивается с сервера; запись или «не нашёл» — нет (#927)")
    func changedOffCopy() throws {
        let transferBody = """
            {"success":true,"data":{"status":"saved","text":"перевёл 100000 с карты на наличные","source":"ios",\
            "transactions":[],"ack":{"title":"Перевёл","summary":"Карта → Наличные · 100 000 сум","actions":[]}}}
            """
        let phrase = pending("перевёл 100000 с карты на наличные")
        let moved = try sent(phrase, body: transferBody)
        #expect(QueueEvents.changedOffCopy(previous: state([phrase]), now: state([moved])))
        // Told once: the same answer on the next update is not news
        #expect(QueueEvents.changedOffCopy(previous: state([moved]), now: state([moved])) == false)

        let coffee = pending()
        let written = try sent(coffee, body: CaptureReplyBodies.coffee)
        #expect(QueueEvents.changedOffCopy(previous: state([coffee]), now: state([written])) == false)

        let car = pending("машина 1.2 млрд")
        let refused = try sent(car, body: CaptureReplyBodies.carOnlyNotWritten)
        #expect(QueueEvents.changedOffCopy(previous: state([car]), now: state([refused])) == false)

        // A question of the assistant changed nothing yet
        let command = pending("удали вчерашнее такси")
        let asked = try sent(command, body: CaptureReplyBodies.deleteTaxiCommand)
        #expect(QueueEvents.changedOffCopy(previous: state([command]), now: state([asked])) == false)
    }
}
