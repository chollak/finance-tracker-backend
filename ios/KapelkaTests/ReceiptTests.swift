import Foundation
import Testing
import UIKit
@testable import Kapelka

/// A bank's receipt shared to Kapelka (#629): its text read on the phone, the Apple Pay payment of the queue it is, and
/// the steps of «Сверка по выписке» it goes through. Made-up receipts only.
@Suite("Чек банка")
struct ReceiptTests {
    // MARK: - Files

    @Test("текст PDF читает PDFKit на телефоне")
    func pdfText() async throws {
        let renderer = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 300, height: 200))
        let data = renderer.pdfData { context in
            context.beginPage()
            let font = UIFont.systemFont(ofSize: 12)
            ("Uzum Bank" as NSString).draw(at: CGPoint(x: 10, y: 10), withAttributes: [.font: font])
            ("Сумма платежа: 2 500.00 сум" as NSString).draw(at: CGPoint(x: 10, y: 40), withAttributes: [.font: font])
        }
        let text = try await ReceiptReader.text(ofPDF: data)
        #expect(text.contains("Uzum Bank"))
        #expect(text.contains("Сумма платежа: 2 500.00 сум"))
    }

    @Test("PDF, нарисованный столбцами, — те же ряды «подпись<TAB>значение», сверху вниз")
    func pdfColumns() async throws {
        let renderer = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 300, height: 200))
        let data = renderer.pdfData { context in
            context.beginPage()
            let font = UIFont.systemFont(ofSize: 12)
            // Every label first, then every value: PDFKit's own string keeps this order
            ("Сумма" as NSString).draw(at: CGPoint(x: 10, y: 40), withAttributes: [.font: font])
            ("Итого" as NSString).draw(at: CGPoint(x: 10, y: 70), withAttributes: [.font: font])
            ("2 500.00 сум" as NSString).draw(at: CGPoint(x: 180, y: 40), withAttributes: [.font: font])
            ("2 500.00 сум" as NSString).draw(at: CGPoint(x: 180, y: 70), withAttributes: [.font: font])
        }
        let text = try await ReceiptReader.text(ofPDF: data)
        #expect(text == "Сумма\t2 500.00 сум\nИтого\t2 500.00 сум")
    }

    @Test("текст картинки читает Vision на телефоне, подпись и значение — одной строкой")
    func pictureText() async throws {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 600, height: 200))
        let image = renderer.image { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 600, height: 200))
            let font = UIFont.systemFont(ofSize: 32, weight: .medium)
            ("Total" as NSString).draw(at: CGPoint(x: 20, y: 80), withAttributes: [.font: font])
            ("8000 UZS" as NSString).draw(at: CGPoint(x: 380, y: 80), withAttributes: [.font: font])
        }
        let text = try await ReceiptReader.text(ofImage: try #require(image.pngData()))
        #expect(text == "Total\t8000 UZS")
    }

    @Test("PDF, картинка и выписка различаются по расширению")
    func kinds() {
        #expect(ReceiptReader.isReceipt(URL(filePath: "/tmp/4466_03.12.2026_uzum.pdf")))
        #expect(ReceiptReader.isReceipt(URL(filePath: "/tmp/IMG_0001.JPG")))
        #expect(ReceiptReader.isReceipt(URL(filePath: "/tmp/check.png")))
        #expect(!ReceiptReader.isReceipt(URL(filePath: "/tmp/Statement.xlsx")))
    }

    // MARK: - The Apple Pay payment of the queue

    /// 14:32:05 in Tashkent: the queue harness's clock.
    private static let paidAt = "2026-10-29T14:31:40+05:00"

    private static func operation(_ id: String = "receipt:uzum:0123456789abcdef0123", amount: Int = 250_000,
                                  at occurredAt: String = paidAt, card: String = "0455") throws -> StatementOperation {
        try Self.decode(StatementBodies.operation(
            id, card: card, source: "receipt", amount: amount, merchant: "DEMO SERVICE TASHKENT", at: occurredAt
        ))
    }

    private static func decode(_ json: String) throws -> StatementOperation {
        try JSONDecoder().decode(StatementOperation.self, from: Data(json.utf8))
    }

    /// A payment Wallet gave 0, kept on the phone by the app before #986: a receipt still fills it in. Since #986 such a
    /// payment goes to the server with 0, and the receipt's commit writes over it there (`guessedFare.ts`).
    private static func legacyZero(_ harness: QueueHarness) throws -> Capture {
        var capture = Capture(
            clientId: UUID(), text: "", capturedAt: harness.clock.now, timeZoneIdentifier: "Asia/Tashkent",
            payment: Payment(walletAmount: "0,00\u{00A0}UZS", amount: nil, currency: nil, merchant: "DEMO SERVICE", card: "Uzum Visa")
        )
        capture.state = .rejected
        capture.rejection = WalletAmount.Problem.zero.reason(wallet: "")
        var state = try harness.store.load()
        state.captures.append(capture)
        try harness.store.save(state)
        return capture
    }

    @Test("оплата с суммой 0 той же карты в пределах минут — та самая; чужая карта и далёкое время — нет")
    func zeroAmountMatch() async throws {
        let harness = try QueueHarness()
        let zero = try Self.legacyZero(harness)
        let queue = harness.makeQueue()
        #expect(ReceiptPayments.isZero(zero))
        let captures = await queue.state().captures
        let account: (String) -> String? = { $0 == "Uzum Visa" ? "uzum" : nil }

        #expect(ReceiptPayments.match(try Self.operation(), accountId: "uzum", in: captures, accountOfCard: account)
            == .zeroAmount(zero))
        // Another account of the receipt's card: not this payment
        #expect(ReceiptPayments.match(try Self.operation(), accountId: "tbc", in: captures, accountOfCard: account) == nil)
        // Twenty minutes off: not this payment
        #expect(ReceiptPayments.match(try Self.operation(at: "2026-10-29T14:52:30+05:00"), accountId: "uzum", in: captures,
                                      accountOfCard: account) == nil)
        // The card's account unknown on the phone: offered, the screen asks «другая?»
        #expect(ReceiptPayments.match(try Self.operation(), accountId: "uzum", in: captures, accountOfCard: { _ in nil })
            == .zeroAmount(zero))
        // A transfer's debit is not an Apple Pay payment
        let transfer = try Self.decode(StatementBodies.operation(
            "receipt:payme:a1", card: "0455", source: "receipt", amount: 250_000, kind: "card_transfer", at: Self.paidAt
        ))
        #expect(ReceiptPayments.match(transfer, accountId: "uzum", in: captures, accountOfCard: account) == nil)
    }

    @Test("ждущая отправки оплата с той же суммой — запишется сама, чек её не повторит")
    func waitingMatch() async throws {
        let harness = try QueueHarness(transport: FakeTransport([.failure(.notConnectedToInternet)]))
        let queue = harness.makeQueue()
        let waiting = try await queue.addPayment(PaymentInput(amountNumber: 2500, amountCurrency: "UZS", merchant: "DEMO", card: "Uzum Visa"))
        let captures = await queue.state().captures
        #expect(ReceiptPayments.match(try Self.operation(), accountId: "uzum", in: captures, accountOfCard: { _ in "uzum" })
            == .waiting(waiting))
        #expect(ReceiptPayments.match(try Self.operation(amount: 300_000), accountId: "uzum", in: captures,
                                      accountOfCard: { _ in "uzum" }) == nil)
    }

    @Test("сумма чека — в ту же оплату: тот же clientId и время, ждёт и уходит на /payment")
    func fillAmount() async throws {
        let harness = try QueueHarness()
        let zero = try Self.legacyZero(harness)
        let queue = harness.makeQueue()

        let filled = try #require(try await queue.fillAmount(zero.clientId, amountMinor: 250_050))
        #expect(filled.clientId == zero.clientId)
        #expect(filled.capturedAt == zero.capturedAt)
        #expect(filled.state == .pending)
        #expect(filled.payment?.amount == "2500.50")
        #expect(filled.payment?.currency == "UZS")
        #expect(filled.payment?.merchant == "DEMO SERVICE")
        // Only once: it is not a payment without an amount any more
        #expect(try await queue.fillAmount(zero.clientId, amountMinor: 250_050) == nil)

        await queue.flush()
        let body = try #require(try await harness.transport.paymentBodies().first)
        #expect(body.amount == "2500.50")
        #expect(body.clientId == zero.clientId.uuidString.lowercased())
        #expect(try harness.store.load().captures.map(\.state) == [.sent])
    }
}

/// A receipt through the steps of «Сверка по выписке» (#629) against a scripted server.
@MainActor
@Suite("Чек банка: шаги на телефоне")
struct ReceiptFlowTests {
    private final class Filled: @unchecked Sendable {
        private let lock = NSLock()
        private var calls: [(UUID, Int)] = []
        var value: [(UUID, Int)] { lock.withLock { calls } }
        func add(_ clientId: UUID, _ amount: Int) { lock.withLock { calls.append((clientId, amount)) } }
    }

    nonisolated private static let book = StatementBook(
        accounts: [
            AccountBalance(account: CopyAccount(id: "tbc", name: "Карта TBC", kind: "card", currency: "UZS", openingBalanceMinor: 0,
                                                openingDate: "2026-10-01", openingAt: nil, isHidden: false, sortOrder: 0, seq: 1),
                           balanceMinor: 0),
            AccountBalance(account: CopyAccount(id: "humo", name: "Humo", kind: "card", currency: "UZS", openingBalanceMinor: 0,
                                                openingDate: "2026-10-01", openingAt: nil, isHidden: false, sortOrder: 1, seq: 1),
                           balanceMinor: 0),
        ],
        categories: []
    )

    private func memory() throws -> (StatementCardMemory, () -> Void) {
        let suite = "receipt-flow-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        return (StatementCardMemory(defaults: defaults), { defaults.removePersistentDomain(forName: suite) })
    }

    private func receiptFile() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appending(path: "629-\(UUID().uuidString)-receipt.pdf")
        try Data("%PDF".utf8).write(to: url)
        return url
    }

    @Test("перевод человеку: карта получателя «Не моя» — в сверку идёт только списание, текст чека — только текстом")
    func strangersCard() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        memory.remember(["1111": "tbc"])
        let debit = StatementBodies.operation("receipt:alif:1", card: "1111", source: "receipt", amount: 800_000, kind: "card_transfer")
        let credit = StatementBodies.operation("receipt:alif:1:to", card: "3333", source: "receipt", amount: 800_000,
                                               direction: "credit", kind: "card_transfer")
        let transport = FakeTransport([
            .http(200, body: StatementBodies.parsed(source: "receipt", [debit, credit])),
            .http(200, body: StatementBodies.review(ask: [StatementBodies.askItem(debit, account: "tbc", reason: "card_transfer")],
                                                    summary: #"{"operations":1,"from":"2026-11-21","to":"2026-11-21"}"#)),
        ])
        let settings = TestSettings()
        let flow = StatementFlow(
            client: StatementClient(configuration: { settings.recordsAccess }, transport: transport),
            memory: memory, loadBook: { Self.book }, synced: {},
            receipts: ReceiptQueue(readFile: { _ in "Номер транзакции 1\nИСПОЛНЕНО" })
        )
        await flow.load()
        await flow.add([try receiptFile()])

        #expect(flow.isReceiptOnly)
        #expect(flow.cardWithoutAccount == "3333")
        #expect(flow.isReceiptCard("3333"))
        flow.markNotMine("3333")
        #expect(flow.canReview)
        #expect(flow.reviewOperations.map(\.externalId) == ["receipt:alif:1"])
        #expect(memory.account(for: "3333") == nil)
        await flow.startReview()
        #expect(flow.step == .review)

        let requests = await transport.requests
        #expect(requests.map { $0.url?.path() } == ["/api/statements/receipt", "/api/statements/review"])
        let sent = try #require(try JSONSerialization.jsonObject(with: requests[0].httpBody ?? Data()) as? [String: String])
        #expect(sent["text"] == "Номер транзакции 1\nИСПОЛНЕНО")
        let review = try #require(try JSONSerialization.jsonObject(with: requests[1].httpBody ?? Data()) as? [String: Any])
        #expect((review["operations"] as? [Any])?.count == 1)
        #expect(review["cards"] as? [[String: String]] == [["cardLast4": "1111", "accountId": "tbc"]])
    }

    @Test("чек к оплате Apple Pay с суммой 0: сумма уходит в неё, второй записи нет — commit не вызывается")
    func zeroAmountPayment() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        memory.remember(["0455": "tbc"])
        let purchase = StatementBodies.operation("receipt:uzum:0123456789abcdef0123", card: "0455", source: "receipt", amount: 250_000,
                                                 merchant: "DEMO SERVICE TASHKENT")
        let transport = FakeTransport([
            .http(200, body: StatementBodies.parsed(source: "receipt", [purchase])),
            .http(200, body: StatementBodies.review(
                new: [StatementBodies.newItem(purchase, account: "tbc", category: StatementBodies.category("other", "Другое"))],
                summary: #"{"operations":1,"from":"2026-11-21","to":"2026-11-21"}"#
            )),
        ])
        let zero = Capture(clientId: UUID(), text: "", capturedAt: Date(), timeZoneIdentifier: "Asia/Tashkent",
                           payment: Payment(walletAmount: "0,00 UZS", amount: nil, currency: nil, merchant: "DEMO", card: "Uzum Visa"))
        let filled = Filled()
        let settings = TestSettings()
        let flow = StatementFlow(
            client: StatementClient(configuration: { settings.recordsAccess }, transport: transport),
            memory: memory, loadBook: { Self.book }, synced: {},
            receipts: ReceiptQueue(
                match: { operation, accountId in operation.kind == "purchase" && accountId == "tbc" ? .zeroAmount(zero) : nil },
                fill: { clientId, amount in filled.add(clientId, amount); return true },
                readFile: { _ in "Uzum" }
            )
        )
        await flow.load()
        await flow.add([try receiptFile()])
        await flow.startReview()

        #expect(flow.activePayments.map(\.externalId) == ["receipt:uzum:0123456789abcdef0123"])
        #expect(flow.body.isEmpty)
        #expect(flow.actionCount == 1)
        await flow.commit()

        #expect(flow.step == .done)
        #expect(filled.value.map(\.0) == [zero.clientId])
        #expect(filled.value.map(\.1) == [250_000])
        #expect(flow.done?.filled.map(\.clientId) == [zero.clientId])
        #expect(await transport.requests.map { $0.url?.path() } == ["/api/statements/receipt", "/api/statements/review"])
    }

    @Test("«Другая» — чек пишется как обычная операция")
    func notThisPayment() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        memory.remember(["0455": "tbc"])
        let purchase = StatementBodies.operation("receipt:uzum:0123456789abcdef0123", card: "0455", source: "receipt", amount: 250_000)
        let transport = FakeTransport([
            .http(200, body: StatementBodies.parsed(source: "receipt", [purchase])),
            .http(200, body: StatementBodies.review(
                new: [StatementBodies.newItem(purchase, account: "tbc", category: StatementBodies.category("other", "Другое"))],
                summary: #"{"operations":1,"from":"2026-11-21","to":"2026-11-21"}"#
            )),
            .http(200, body: StatementBodies.committed()),
        ])
        let zero = Capture(clientId: UUID(), text: "", capturedAt: Date(), timeZoneIdentifier: "Asia/Tashkent",
                           payment: Payment(walletAmount: "0", amount: nil, currency: nil, merchant: nil, card: nil))
        let settings = TestSettings()
        let flow = StatementFlow(
            client: StatementClient(configuration: { settings.recordsAccess }, transport: transport),
            memory: memory, loadBook: { Self.book }, synced: {},
            receipts: ReceiptQueue(match: { _, _ in .zeroAmount(zero) }, readFile: { _ in "Uzum" })
        )
        await flow.load()
        await flow.add([try receiptFile()])
        await flow.startReview()
        flow.notThisPayment("receipt:uzum:0123456789abcdef0123")
        #expect(flow.body.count == 1)
        await flow.commit()
        #expect(await transport.requests.last?.url?.path() == "/api/statements/commit")
    }

    @Test("без связи чек остаётся на экране, «Повторить» отправляет тот же текст")
    func offlineRetry() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        let purchase = StatementBodies.operation("receipt:uzum:0123456789abcdef0123", card: "0455", source: "receipt")
        let transport = FakeTransport([
            .failure(.notConnectedToInternet),
            .http(200, body: StatementBodies.parsed(source: "receipt", [purchase])),
        ])
        let settings = TestSettings()
        let flow = StatementFlow(
            client: StatementClient(configuration: { settings.recordsAccess }, transport: transport),
            memory: memory, loadBook: { Self.book }, synced: {},
            receipts: ReceiptQueue(readFile: { _ in "Uzum text" })
        )
        await flow.load()
        await flow.add([try receiptFile()])
        let file = try #require(flow.files.first)
        #expect(file.state == .failed(StatementFailure.later(.offline).receiptMessage))
        #expect(flow.canRetry(file))

        await flow.retry(file.id)
        #expect(flow.operations.map(\.externalId) == ["receipt:uzum:0123456789abcdef0123"])
        let bodies = await transport.requests.map { String(data: $0.httpBody ?? Data(), encoding: .utf8) ?? "" }
        #expect(bodies.allSatisfy { $0.contains("Uzum text") })
    }

    @Test("без связи чек сохраняется на телефоне: новое открытие сверки показывает и отправляет его (#647)")
    func offlineWaitsForNextOpening() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        let waiting = WaitingReceipts(file: FileManager.default.temporaryDirectory
            .appending(path: "647-\(UUID().uuidString)/waiting-receipts.json"))
        defer { try? FileManager.default.removeItem(at: waiting.file.deletingLastPathComponent()) }
        let settings = TestSettings()

        let offline = FakeTransport([.failure(.notConnectedToInternet)])
        let first = StatementFlow(
            client: StatementClient(configuration: { settings.recordsAccess }, transport: offline),
            memory: memory, loadBook: { Self.book }, synced: {},
            receipts: ReceiptQueue(readFile: { _ in "Uzum text" }), waiting: waiting
        )
        await first.load()
        await first.add([try receiptFile()])
        let kept = try #require(waiting.all().first)
        #expect(kept.text == "Uzum text")
        #expect(kept.id == first.files.first?.id)

        // The screen closed; the next opening sends it as it loads
        let purchase = StatementBodies.operation("receipt:uzum:0123456789abcdef0123", card: "0455", source: "receipt")
        let online = FakeTransport([.http(200, body: StatementBodies.parsed(source: "receipt", [purchase]))])
        let second = StatementFlow(
            client: StatementClient(configuration: { settings.recordsAccess }, transport: online),
            memory: memory, loadBook: { Self.book }, synced: {},
            receipts: ReceiptQueue(), waiting: waiting
        )
        await second.load()
        #expect(second.files.map(\.id) == [kept.id])
        #expect(second.operations.map(\.externalId) == ["receipt:uzum:0123456789abcdef0123"])
        #expect(waiting.all().isEmpty)
        let body = await online.requests.first.flatMap { $0.httpBody.flatMap { String(data: $0, encoding: .utf8) } }
        #expect(body?.contains("Uzum text") == true)
    }

    @Test("ждущий чек: «Убрать файл» и отказ сервера стирают его текст с телефона (#647)")
    func waitingGoes() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        let waiting = WaitingReceipts(file: FileManager.default.temporaryDirectory
            .appending(path: "647-\(UUID().uuidString)/waiting-receipts.json"))
        defer { try? FileManager.default.removeItem(at: waiting.file.deletingLastPathComponent()) }
        let settings = TestSettings()
        let transport = FakeTransport([
            .failure(.notConnectedToInternet),
            .failure(.notConnectedToInternet),
            .http(400, body: #"{"success":false,"error":{"code":"STATEMENT_UNREADABLE","message":"x","context":{"reason":"unknown_format"}}}"#),
        ])
        let flow = StatementFlow(
            client: StatementClient(configuration: { settings.recordsAccess }, transport: transport),
            memory: memory, loadBook: { Self.book }, synced: {},
            receipts: ReceiptQueue(readFile: { _ in "Uzum text" }), waiting: waiting
        )
        await flow.load()
        await flow.add([try receiptFile()])
        await flow.add([try receiptFile()])
        #expect(waiting.all().count == 2)

        flow.remove(try #require(flow.files.first).id)
        #expect(waiting.all().count == 1)
        await flow.retry(try #require(flow.files.first).id)
        #expect(waiting.all().isEmpty)

        waiting.keep(id: UUID(), name: "a.pdf", text: "x")
        waiting.removeAll()
        #expect(waiting.all().isEmpty)
    }
}
