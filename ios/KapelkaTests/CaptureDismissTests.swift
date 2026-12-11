import Foundation
import Testing
@testable import Kapelka

/// «Убрать» на «Записать» (FT-220, проверка): «Не нашёл операцию» и ошибка на сервере записи не создали, поэтому строку
/// можно убрать с телефона, ничего не потеряв. Записанное и то, что ещё может уйти, так не убрать.
@Suite("Убрать строку из очереди")
struct CaptureDismissTests {
    private static let notFound = ServerReply.saved(
        status: "no_transaction",
        title: "Не нашёл операцию",
        summary: "Не удалось распознать сумму или операцию"
    )

    @Test("«не нашёл операцию» и ошибка убираются и не возвращаются после перезапуска")
    func dismissedGoForGood() async throws {
        let harness = try QueueHarness(transport: FakeTransport([
            .http(200, body: Self.notFound),
            .http(400, body: ServerReply.textTooLong),
            .http(200),
        ]))
        let queue = harness.makeQueue()
        let hello = try await queue.add("привет")
        let refused = try await queue.add("кофе 250к")
        let saved = try await queue.add("кофе 25к")
        await queue.flush()

        #expect(try await queue.dismiss(hello.clientId))
        #expect(try await harness.makeQueue().dismiss(refused.clientId))

        #expect(try harness.store.load().captures.map(\.clientId) == [saved.clientId])
        #expect(await harness.makeQueue().state().captures.map(\.clientId) == [saved.clientId])
    }

    @Test("записанную, ждущую и ту, чей запрос в пути, не убрать")
    func othersStay() async throws {
        let answer = Gate()
        let harness = try QueueHarness(transport: FakeTransport([
            .http(200, body: ServerReply.saved(status: "needs_review", title: "Нужно проверить")),
            .held(answer, .http(200)),
        ]))
        let queue = harness.makeQueue()
        let review = try await queue.add("перевёл 500к")
        await queue.flush()
        let waiting = try await queue.add("такси 30к")

        #expect(try await queue.dismiss(review.clientId) == false)

        async let sending: Void = queue.flush()
        #expect(await eventually { await harness.transport.requests.count == 2 })
        #expect(try await queue.dismiss(waiting.clientId) == false)
        answer.open()
        await sending
        #expect(try await queue.dismiss(UUID()) == false)

        #expect(try harness.store.load().captures.map(\.clientId) == [review.clientId, waiting.clientId])
    }

    @Test("в строке: «Удалить» — у ждущей, «Убрать» — у «не нашёл операцию» и ошибки")
    func rowActions() {
        let kinds: [CaptureRow.Kind] = [.waiting, .sending, .notFound, .error]
        let rows = kinds.map { CaptureRow(id: UUID(), kind: $0, status: "", text: "", reason: nil) }

        #expect(rows.map(\.canDelete) == [true, false, false, false])
        #expect(rows.map(\.canDismiss) == [false, false, true, true])
    }

    @Test("«Исправить» — у фразы, которую сервер не записал; у оплаты и ждущей — нет (#923)")
    func editAction() {
        let phrase = CaptureRow(id: UUID(), kind: .notFound, status: "", text: "такси", reason: nil)
        let refused = CaptureRow(id: UUID(), kind: .error, status: "", text: "кофе", reason: nil)
        let payment = CaptureRow(id: UUID(), kind: .error, status: "", text: "Korzinka · 0", reason: nil, isPayment: true)
        let waiting = CaptureRow(id: UUID(), kind: .waiting, status: "", text: "обед", reason: nil)

        #expect([phrase, refused, payment, waiting].map(\.canEdit) == [true, true, false, false])
    }

    @Test("«Убрать все» — когда убрать можно две строки и больше (#923)")
    func dismissAll() {
        let row = { (kind: CaptureRow.Kind) in CaptureRow(id: UUID(), kind: kind, status: "", text: "", reason: nil) }

        #expect(CaptureRow.offersDismissAll([row(.notFound), row(.waiting)]) == false)
        #expect(CaptureRow.offersDismissAll([row(.notFound), row(.error), row(.waiting)]))
    }
}
