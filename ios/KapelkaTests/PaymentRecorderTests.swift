import Foundation
import Testing
@testable import Kapelka

/// «Записать оплату» from the Wallet automation: the payment on disk first, the card noticed for the settings, one try
/// to send, and one notification line on the result instead of a dialog to dismiss (FT-179, Shukur's decision of
/// 2026-10-30). What the server answered is the pass's notification (FT-253, `BackgroundNoticeFlowTests`): the command
/// itself tells only «уйдёт позже» and a refusal on the phone.
@Suite("Команда «Записать оплату»")
final class PaymentRecorderTests {
    private static let mazzali = PaymentInput(
        amount: "28\u{00A0}000,00\u{00A0}UZS",
        merchant: "Ooo Mazzali Super Food",
        card: "TBC Uzbekistan"
    )

    private let suite = "kapelka-tests-recorder-\(UUID().uuidString)"

    deinit {
        UserDefaults.standard.removePersistentDomain(forName: suite)
    }

    private let notices = PostedNotices()

    private func makeRecorder(_ harness: QueueHarness, configured: Bool = true) throws -> (PaymentRecorder, CardAccountStore) {
        let cards = CardAccountStore(defaults: try #require(UserDefaults(suiteName: suite)))
        let queue = harness.makeQueue()
        let notices = notices
        let recorder = PaymentRecorder(
            queue: queue,
            cards: cards,
            send: { await queue.flush() },
            isConfigured: { configured },
            notify: { await notices.post($0) },
            journal: .scratch()
        )
        return (recorder, cards)
    }

    /// The command as the automation runs it: the queue sent within `BackgroundSend.run`'s budget, here 200 ms.
    private func makeBackgroundRecorder(_ harness: QueueHarness) throws -> (PaymentRecorder, CaptureQueue) {
        let cards = CardAccountStore(defaults: try #require(UserDefaults(suiteName: suite)))
        let queue = harness.makeQueue()
        let clock = harness.clock
        let background = BackgroundSend(
            queue: queue,
            scheduler: FakeRefreshScheduler(),
            now: { clock.now },
            budget: .milliseconds(200)
        )
        let notices = notices
        let recorder = PaymentRecorder(
            queue: queue,
            cards: cards,
            send: { await background.run() },
            isConfigured: { true },
            notify: { await notices.post($0) },
            journal: .scratch()
        )
        return (recorder, queue)
    }

    /// A waiting payment names the amount as its later «Записал: …» will (`MoneyText`), not as Wallet wrote it.
    private static let mazzaliLine = "Ooo Mazzali Super Food · \u{2212}28\u{00A0}000\u{00A0}сум"

    @Test("записалось или «нужно проверить» — команда своего уведомления не шлёт: «Записал: …» даёт проход (FT-253)")
    func recordedOnline() async throws {
        let harness = try QueueHarness(transport: FakeTransport([
            .http(200, body: ServerReply.saved(summary: "Ooo Mazzali Super Food · 28 000 сум · Кафе")),
            .http(200, body: ServerReply.saved(
                status: "needs_review",
                title: "Нужно проверить",
                summary: "Ytt Abduvoxidov Davronbek · 25 000 сум · Другое?"
            )),
        ]))
        let (recorder, _) = try makeRecorder(harness)

        try await recorder.record(Self.mazzali)
        try await recorder.record(PaymentInput(amount: "25 000,00 UZS", merchant: "Ytt Abduvoxidov Davronbek", card: "TBC Uzbekistan"))

        #expect(await notices.texts.isEmpty)
        #expect(try harness.store.load().captures.map(\.state) == [.sent, .sent])
    }

    @Test("сети нет — оплата в очереди, в уведомлении: нет связи, уйдёт, когда появится сеть; сумма как в «Записал: …»")
    func queuedOffline() async throws {
        let harness = try QueueHarness(transport: FakeTransport([.failure(.notConnectedToInternet)]))
        let (recorder, _) = try makeRecorder(harness)

        try await recorder.record(Self.mazzali)

        #expect(await notices.texts == ["\(Self.mazzaliLine) — нет связи, уйдёт, когда появится сеть"])
        #expect(await notices.places == [.capture])
        #expect(try harness.store.load().captures.map(\.state) == [.pending])
    }

    @Test("сеть есть, сервер не ответил (таймаут, 5xx) — «сервер не ответил, уйдёт позже» (FT-256)")
    func queuedNoAnswer() async throws {
        let harness = try QueueHarness(transport: FakeTransport([.failure(.timedOut), .http(502, body: "Bad Gateway")]))
        let (recorder, _) = try makeRecorder(harness)

        try await recorder.record(Self.mazzali)
        try await recorder.record(Self.mazzali)

        #expect(await notices.texts == [
            "\(Self.mazzaliLine) — сервер не ответил, уйдёт позже",
            "\(Self.mazzaliLine) — сервер не ответил, уйдёт позже",
        ])
        #expect(await notices.places == [.capture, .capture])
    }

    @Test("другая валюта — не отправляется, в уведомлении причина")
    func otherCurrency() async throws {
        let harness = try QueueHarness()
        let (recorder, _) = try makeRecorder(harness)

        try await recorder.record(PaymentInput(amount: "10,00 €", merchant: "Shop", card: "Visa"))

        #expect(await notices.texts == [
            "Не записал: Shop · 10,00 €\nВалюта EUR — Kapelka пишет только сумы и доллары, запишите оплату вручную",
        ])
        #expect(await notices.places == [.capture])
        #expect(await harness.transport.requests.isEmpty)
    }

    @Test("«Проезд без суммы» выключен, Wallet не дал ни магазина, ни суммы — уведомление говорит, что это за оплата")
    func nothingFromWallet() async throws {
        let harness = try QueueHarness()
        let (recorder, _) = try makeRecorder(harness)
        try #require(UserDefaults(suiteName: suite)).set(0, forKey: CardAccountStore.transitFareKey)

        try await recorder.record(PaymentInput())

        #expect(await notices.texts == ["Не записал: Оплата Apple Pay\nWallet не передал сумму — запишите оплату вручную"])
        #expect(await harness.transport.requests.isEmpty)
    }

    /// 2026-12-07: метро и автобус по Apple Pay (TBC, «Avtomatlashtirilgan T», 2 500 сум) — автоматизация «Транзакция»
    /// бежит до того, как банк знает сумму: Wallet даёт 0 и пустой магазин. Такая поездка не теряется (#734).
    @Test("проезд: Wallet дал 0 без магазина — запись «Проезд» с суммой из настроек, сервер ставит «Проверить»")
    func transitTap() async throws {
        let harness = try QueueHarness(transport: FakeTransport([
            .http(200, body: ServerReply.saved(status: "needs_review", title: "Нужно проверить", summary: "Проезд · 2 500 сум · Транспорт")),
        ]))
        let (recorder, _) = try makeRecorder(harness)

        try await recorder.record(PaymentInput(amountNumber: 0, card: "TBC Uzbekistan"))

        let requests = await harness.transport.requests
        #expect(requests.map { $0.url?.path() } == ["/api/quick-capture/payment"])
        let body = try #require(requests.first?.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: Any] })
        #expect(body["amount"] as? String == "2500.00")
        #expect(body["currency"] as? String == "UZS")
        #expect(body["merchant"] as? String == "Проезд")
        #expect(body["needsReview"] as? Bool == true)
        #expect(try harness.store.load().captures.map(\.state) == [.sent])
    }

    @Test("проезд: сумма из настроек; оплата с магазином или в долларах без суммы остаётся на телефоне")
    func transitFareOnlyForTransit() throws {
        let fare = 3_000_00
        let tap = Payment.from(PaymentInput(amountNumber: 0, transitFareMinor: fare))
        #expect(tap.problem == nil)
        #expect(tap.payment.amount == "3000.00")
        #expect(tap.payment.amountGuessed == true)
        #expect(tap.payment.line == "Проезд · 3\u{00A0}000,00\u{00A0}UZS")
        // With Wallet's code too, and with the old text field «0,00 UZS»
        #expect(Payment.from(PaymentInput(amountNumber: 0, amountCurrency: "UZS", transitFareMinor: fare)).payment.amount == "3000.00")
        #expect(Payment.from(PaymentInput(amount: "0,00\u{00A0}UZS", transitFareMinor: fare)).payment.amount == "3000.00")

        let shop = Payment.from(PaymentInput(amountNumber: 0, amountCurrency: "UZS", merchant: "KORZINKA 24", transitFareMinor: fare))
        #expect(shop.problem == "Wallet передал сумму 0 — запишите оплату вручную")
        let dollars = Payment.from(PaymentInput(amountNumber: 0, currency: .usd, transitFareMinor: fare))
        #expect(dollars.problem != nil)
        let euro = Payment.from(PaymentInput(amountNumber: 0, amountCurrency: "EUR", transitFareMinor: fare))
        #expect(euro.problem != nil)
        let usual = Payment.from(PaymentInput(amountNumber: 28_000, amountCurrency: "UZS", merchant: "Shop", transitFareMinor: fare))
        #expect(usual.payment.amount == "28000.00")
        #expect(usual.payment.amountGuessed == nil)
    }

    @Test("сервер отказал (400) — команда молчит: «Не записал: …» даёт проход (FT-253)")
    func refusedByServer() async throws {
        let harness = try QueueHarness(transport: FakeTransport([.http(400, body: ServerReply.paymentAmountRefused)]))
        let (recorder, _) = try makeRecorder(harness)

        try await recorder.record(Self.mazzali)

        #expect(await notices.texts.isEmpty)
        #expect(try harness.store.load().captures.map(\.state) == [.rejected])
    }

    @Test("без адреса или с отказом в токене — оплата в очереди, уведомление просит настройки")
    func notConfigured() async throws {
        let harness = try QueueHarness(settings: TestSettings(configured: false))
        let (recorder, _) = try makeRecorder(harness, configured: false)
        try await recorder.record(Self.mazzali)

        let refused = try QueueHarness(transport: FakeTransport([.http(401, body: ServerReply.invalidToken)]))
        let (recorderRefused, _) = try makeRecorder(refused)
        try await recorderRefused.record(Self.mazzali)

        #expect(await notices.texts == [
            "\(Self.mazzaliLine) — в очереди: укажите адрес и токен в настройках Kapelka",
            // Why the token: the token's own one notice says it (FT-253)
            "\(Self.mazzaliLine) — в очереди до нового токена",
        ])
        #expect(await notices.places == [.settings, .settings])
    }

    @Test("429 — «сервер просит подождать», а не «нет связи»")
    func rateLimited() async throws {
        let harness = try QueueHarness(transport: FakeTransport([
            .http(429, body: ServerReply.rateLimited, headers: ["Retry-After": "120"]),
        ]))
        let (recorder, _) = try makeRecorder(harness)

        try await recorder.record(Self.mazzali)

        #expect(await notices.texts == ["\(Self.mazzaliLine) — сервер просит подождать, уйдёт позже"])
        #expect(await notices.places == [.capture])
    }

    @Test("сумма ждущей оплаты — в сотых, как её покажет «Записал: …»; доллары с центами")
    func waitingAmount() async throws {
        let harness = try QueueHarness(transport: FakeTransport([.failure(.notConnectedToInternet)]))
        let (recorder, _) = try makeRecorder(harness)

        try await recorder.record(PaymentInput(amount: "4.50", currency: .usd, merchant: "APPLE.COM/BILL"))

        #expect(await notices.texts == ["APPLE.COM/BILL · \u{2212}4,50\u{00A0}USD — нет связи, уйдёт, когда появится сеть"])
        let payment = try #require(try harness.store.load().captures.first?.payment)
        #expect(payment.amountMinor == 450)
    }

    @Test("сумма контракта в сотых: целые, копейки, нет суммы")
    func amountMinor() {
        func payment(_ amount: String?) -> Payment {
            Payment(walletAmount: "", amount: amount, currency: "UZS", merchant: nil, card: nil)
        }
        #expect(payment("28000.00").amountMinor == 2_800_000)
        #expect(payment("25000").amountMinor == 2_500_000)
        #expect(payment("4.5").amountMinor == 450)
        #expect(payment("1000000000.00").amountMinor == 100_000_000_000)
        #expect(payment(nil).amountMinor == nil)
        #expect(payment("12,50").amountMinor == nil)
        #expect(payment("1.234").amountMinor == nil)
    }

    @Test("одно уведомление на оплату, под её clientId; оплата уже на диске, когда оно уходит")
    func oneNoticePerPayment() async throws {
        let harness = try QueueHarness(transport: FakeTransport([.failure(.notConnectedToInternet)]))
        let (recorder, _) = try makeRecorder(harness)

        try await recorder.record(Self.mazzali)
        try await recorder.record(PaymentInput(amount: "10,00 €", merchant: "Shop"))

        let ids = try harness.store.load().captures.map(\.clientId.uuidString)
        #expect(await notices.ids == ids)
    }

    @Test("ПК спит: уведомление в срок фона, оплата ждёт, повтор — с тем же clientId")
    func sleepingServer() async throws {
        let harness = try QueueHarness(transport: FakeTransport([.hang]))
        let (recorder, queue) = try makeBackgroundRecorder(harness)

        let started = ContinuousClock.now
        try await recorder.record(Self.mazzali)

        #expect(ContinuousClock.now - started < .seconds(2))
        // Not «нет связи»: the network is there, the PC does not answer — the request cut short says so (FT-256)
        #expect(await notices.texts == ["\(Self.mazzaliLine) — сервер не ответил, уйдёт позже"])
        let waiting = try #require(try harness.store.load().captures.first)
        #expect(waiting.state == .pending)
        #expect(waiting.attempts == 0)

        await queue.flush()
        let ids = try await harness.transport.paymentBodies().map(\.clientId)
        #expect(ids == [waiting.clientId.uuidString.lowercased(), waiting.clientId.uuidString.lowercased()])
        #expect(try harness.store.load().captures.map(\.state) == [.sent])
    }

    @Test("сервер записал фразу перед оплатой, на оплате вышло время команды — «уйдёт позже», а не «не ответил» (#219)")
    func outOfTimeAfterAnswer() async throws {
        let harness = try QueueHarness(transport: FakeTransport([.http(200), .hang]))
        let (recorder, queue) = try makeBackgroundRecorder(harness)
        // A phrase from before, still in the queue: it goes first
        _ = try await queue.add("кофе 25к")

        try await recorder.record(Self.mazzali)

        #expect(await notices.texts == ["\(Self.mazzaliLine) — уйдёт позже"])
        #expect(try harness.store.load().captures.map(\.state) == [.sent, .pending])
    }

    @Test("после паузы 429 сервер отказал фразе (400), на оплате вышло время — не «просит подождать»: паузы нет (#219)")
    func outOfTimeAfterRefusalPastPause() async throws {
        let harness = try QueueHarness(transport: FakeTransport([
            .http(429, body: ServerReply.rateLimited, headers: ["Retry-After": "60"]),
            .http(400, body: ServerReply.textTooLong),
            .hang,
        ]))
        let (recorder, queue) = try makeBackgroundRecorder(harness)
        _ = try await queue.add("кофе 25к")
        await queue.flush()
        harness.clock.advance(by: 120)

        try await recorder.record(Self.mazzali)

        #expect(await notices.texts == ["\(Self.mazzaliLine) — уйдёт позже"])
        let saved = try harness.store.load()
        #expect(saved.captures.map(\.state) == [.rejected, .pending])
        #expect(saved.notBefore == nil)
    }

    @Test("сумма без кода: валюта карты из настроек важнее валюты автоматизации — $4.50 не ляжет как 4,50 сум")
    func cardCurrencyBeforeAutomation() async throws {
        let harness = try QueueHarness()
        let (recorder, cards) = try makeRecorder(harness)
        cards.noticed("Visa Kapitalbank")
        try cards.save([CardAccount(card: "Visa Kapitalbank", account: "", currency: .usd)], removing: [])

        try await recorder.record(PaymentInput(amount: "4.50", currency: .uzs, merchant: "APPLE.COM/BILL", card: "Visa Kapitalbank"))

        let body = try #require(try await harness.transport.paymentBodies().first)
        #expect(body.amount == "4.50")
        #expect(body.currency == "USD")
    }

    @Test("код в сумме важнее валюты карты")
    func walletCodeBeforeCardCurrency() async throws {
        let harness = try QueueHarness()
        let (recorder, cards) = try makeRecorder(harness)
        cards.noticed("TBC Uzbekistan")
        try cards.save([CardAccount(card: "TBC Uzbekistan", account: "", currency: .usd)], removing: [])

        try await recorder.record(Self.mazzali)

        #expect(try await harness.transport.paymentBodies().map(\.currency) == ["UZS"])
    }

    @Test("сумма числом без «Кода валюты»: валюта карты из настроек важнее валюты автоматизации (#398)")
    func numberCardCurrency() async throws {
        let harness = try QueueHarness()
        let (recorder, cards) = try makeRecorder(harness)
        cards.noticed("Visa Kapitalbank")
        try cards.save([CardAccount(card: "Visa Kapitalbank", account: "", currency: .usd)], removing: [])

        try await recorder.record(PaymentInput(amountNumber: 4.5, currency: .uzs, merchant: "APPLE.COM/BILL", card: "Visa Kapitalbank"))
        try await recorder.record(PaymentInput(amountNumber: 4.5, currency: .usd, merchant: "Shop", card: "Humo"))

        let bodies = try await harness.transport.paymentBodies()
        #expect(bodies.map(\.amount) == ["4.50", "4.50"])
        #expect(bodies.map(\.currency) == ["USD", "USD"])
    }

    @Test("«Код валюты» из Wallet важнее валюты карты (#398)")
    func walletCodeNumberBeforeCardCurrency() async throws {
        let harness = try QueueHarness()
        let (recorder, cards) = try makeRecorder(harness)
        cards.noticed("TBC Uzbekistan")
        try cards.save([CardAccount(card: "TBC Uzbekistan", account: "", currency: .usd)], removing: [])

        try await recorder.record(PaymentInput(amountNumber: 28_000, amountCurrency: "UZS", merchant: "Shop", card: "TBC Uzbekistan"))

        let body = try #require(try await harness.transport.paymentBodies().first)
        #expect(body.amount == "28000.00")
        #expect(body.currency == "UZS")
    }

    @Test("у карты нет валюты — валюта автоматизации; нет и её — не отправлено, причина про валюту карты")
    func automationCurrencyThenNothing() async throws {
        let harness = try QueueHarness()
        let (recorder, _) = try makeRecorder(harness)

        try await recorder.record(PaymentInput(amount: "4.50", currency: .usd, merchant: "Shop", card: "Visa"))
        try await recorder.record(PaymentInput(amount: "4.50", merchant: "Shop", card: "Visa"))

        #expect(try await harness.transport.paymentBodies().map(\.currency) == ["USD"])
        #expect(await notices.texts.last?.contains("укажите валюту карты в настройках Kapelka") == true)
        #expect(try harness.store.load().captures.map(\.state) == [.sent, .rejected])
    }

    @Test("карта оплаты появляется в настройках без счёта")
    func cardNoticed() async throws {
        let harness = try QueueHarness()
        let (recorder, cards) = try makeRecorder(harness)

        try await recorder.record(Self.mazzali)

        #expect(cards.cards == [CardAccount(card: "TBC Uzbekistan", account: "")])
    }

    @Test("файл очереди закрыт (до первой разблокировки) — команда падает с ошибкой, а не молчит; уведомления нет")
    func lockedQueueFails() async throws {
        let harness = try QueueHarness()
        _ = try await harness.makeQueue().add("кофе 25к")
        let path = harness.store.fileURL.path()
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path) }
        let (recorder, _) = try makeRecorder(harness)

        await #expect(throws: QueueError.unavailable) { try await recorder.record(Self.mazzali) }
        #expect(await notices.texts.isEmpty)
    }
}

/// The notifications «Записать оплату» posted, in order.
actor PostedNotices {
    private var posted: [Notice] = []

    var texts: [String] { posted.map(\.body) }
    var ids: [String] { posted.map(\.id) }
    var places: [AppPlace] { posted.map(\.opens) }

    func post(_ notice: Notice) {
        posted.append(notice)
    }
}
