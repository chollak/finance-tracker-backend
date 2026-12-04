import Foundation
import Testing
@testable import Kapelka

/// «Сверить остаток» in the app (#640): `POST /api/moves` with `kind: adjustment`, only with the server at hand and only
/// once the queue is empty, the sheet's numbers before saving, and «Вернуть».
@Suite("Сверка остатка")
struct BalanceCorrectionTests {
    private static let created = """
        {"success":true,"data":{"id":"move-1","kind":"adjustment","fromAccountId":null,"toAccountId":"card",\
        "fromAmountMinor":null,"toAmountMinor":-4200000,"date":"2026-12-05","note":null}}
        """
    private static let matches = """
        {"success":false,"error":{"code":"VALIDATION_ERROR","message":"The balance already matches",\
        "context":{"field":"balanceMinor"}}}
        """
    private static let hidden = """
        {"success":false,"error":{"code":"VALIDATION_ERROR","message":"Account «Карта» is hidden",\
        "context":{"field":"accountId"}}}
        """
    private static let notFound = """
        {"success":false,"error":{"code":"NOT_FOUND","message":"Account not found","context":{"resource":"account"}}}
        """

    private static func client(_ transport: FakeTransport, settings: TestSettings = TestSettings()) -> BalanceClient {
        BalanceClient(configuration: { settings.recordsAccess }, transport: transport)
    }

    // MARK: - The client

    @Test("корректировка уходит POST /api/moves с остатком и сессией, ответ — id и разница сервера")
    func adjustSends() async throws {
        let transport = FakeTransport([.http(201, body: Self.created)])
        let adjustment = try await Self.client(transport).adjust(accountId: "card", balanceMinor: 314_000_000)

        #expect(adjustment == BalanceAdjustment(moveId: "move-1", balanceMinor: 314_000_000, differenceMinor: -4_200_000))
        let request = try #require(await transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path() == "/api/moves")
        #expect(request.value(forHTTPHeaderField: "Cookie")?.contains(TestSettings.session) == true)
        let sent = try #require(request.httpBody)
        let body = try #require(JSONSerialization.jsonObject(with: sent) as? [String: Any])
        #expect(body["kind"] as? String == "adjustment")
        #expect(body["accountId"] as? String == "card")
        #expect(body["balanceMinor"] as? Int == 314_000_000)
        #expect(body.count == 3)
    }

    @Test("остаток уже такой — повтор после потерянного ответа ничего не пишет и не ошибка")
    func alreadyMatches() async throws {
        let transport = FakeTransport([.http(400, body: Self.matches)])
        let adjustment = try await Self.client(transport).adjust(accountId: "card", balanceMinor: 314_000_000)
        #expect(adjustment.differenceMinor == 0)
        #expect(!adjustment.isWritten)
    }

    @Test("без связи, без входа, чужой или скрытый счёт — понятная причина")
    func failures() async {
        let cases: [(FakeTransport.Reply, BalanceFailure)] = [
            (.failure(.notConnectedToInternet), .later(.offline)),
            (.failure(.timedOut), .later(.noAnswer)),
            (.http(401, body: "{}"), .signedOut),
            (.http(404, body: Self.notFound), .accountGone),
            (.http(400, body: Self.hidden), .refused),
            (.http(429, body: "{}"), .later(.busy)),
            (.http(502, body: "<html>"), .later(.noAnswer)),
        ]
        for (reply, expected) in cases {
            let transport = FakeTransport([reply])
            await #expect(throws: expected) {
                try await Self.client(transport).adjust(accountId: "card", balanceMinor: 1)
            }
        }
    }

    @Test("без адреса и без сессии — запрос не уходит")
    func notConfigured() async {
        let transport = FakeTransport()
        await #expect(throws: BalanceFailure.notConfigured) {
            try await Self.client(transport, settings: TestSettings(configured: false)).adjust(accountId: "card", balanceMinor: 1)
        }
        let signedOut = TestSettings()
        signedOut.signIn(nil, account: nil)
        await #expect(throws: BalanceFailure.signedOut) {
            try await Self.client(transport, settings: signedOut).adjust(accountId: "card", balanceMinor: 1)
        }
        #expect(await transport.requests.isEmpty)
    }

    @Test("«Вернуть» — DELETE /api/moves/:id")
    func removeSends() async throws {
        let transport = FakeTransport([.http(200, body: #"{"success":true,"data":{}}"#)])
        try await Self.client(transport).remove(moveId: "move-1")
        let request = try #require(await transport.requests.first)
        #expect(request.httpMethod == "DELETE")
        #expect(request.url?.path() == "/api/moves/move-1")
    }

    // MARK: - The queue first

    @Test("очередь пуста — корректировка уходит сразу, копия догоняет")
    func emptyQueue() async throws {
        let transport = FakeTransport([.http(201, body: Self.created)])
        let sent = Counter()
        let synced = Counter()
        let adjuster = BalanceAdjuster.live(
            client: Self.client(transport), waiting: { 0 }, send: { sent.add() }, sync: { synced.add() }
        )
        _ = try await adjuster.adjust("card", 314_000_000)
        #expect(sent.value == 0)
        #expect(await transport.requests.count == 1)
        try await waitUntil { synced.value == 1 }
    }

    @Test("в очереди записи — сначала уходят они; не ушли — корректировки нет, второй раз не посчитаются")
    func queueFirst() async throws {
        let transport = FakeTransport([.http(201, body: Self.created)])
        let waiting = Counter(2)
        let adjuster = BalanceAdjuster.live(
            client: Self.client(transport), waiting: { waiting.value }, send: { waiting.set(0) }, sync: {}
        )
        _ = try await adjuster.adjust("card", 314_000_000)
        #expect(await transport.requests.count == 1)

        let stuck = BalanceAdjuster.live(client: Self.client(transport), waiting: { 3 }, send: {}, sync: {})
        await #expect(throws: BalanceFailure.queueWaiting(3)) {
            try await stuck.adjust("card", 314_000_000)
        }
        #expect(await transport.requests.count == 1)
    }

    @Test("ждут записи и правки копии — обе считаются")
    func waitingCounts() {
        var state = QueueState()
        state.captures = [
            Capture(clientId: UUID(), text: "кофе", capturedAt: Date(), timeZoneIdentifier: "Asia/Tashkent", payment: nil),
            {
                var sent = Capture(clientId: UUID(), text: "чай", capturedAt: Date(), timeZoneIdentifier: "Asia/Tashkent", payment: nil)
                sent.state = .sent
                return sent
            }(),
        ]
        state.operations = [RecordOperation(id: UUID(), recordId: "r1", owner: "1", action: .delete, queuedAt: Date())]
        #expect(BalanceAdjuster.waiting(state) == 2)
    }

    // MARK: - The sheet

    @Test("поле: группы цифр, ноль — тоже остаток, пусто — ничего")
    func entry() {
        #expect(BalanceEntry.formatted("3180000", currency: "UZS") == "3 180 000".replacingOccurrences(of: " ", with: MoneyText.nonBreakingSpace))
        #expect(BalanceEntry.minor("3 180 000", currency: "UZS") == 318_000_000)
        #expect(BalanceEntry.formatted("0", currency: "UZS") == "0")
        #expect(BalanceEntry.minor("0", currency: "UZS") == 0)
        #expect(BalanceEntry.minor("", currency: "UZS") == nil)
        #expect(BalanceEntry.minor("12,5", currency: "USD") == 1_250)
    }

    @Test("до сохранения: сейчас в Kapelka и будущая поправка; совпадает — сохранять нечего")
    @MainActor
    func preview() {
        let correction = BalanceCorrection(
            target: BalanceTarget(id: "card", name: "Карта", currency: "UZS", balanceMinor: 318_000_000),
            adjuster: BalanceAdjuster(adjust: { _, _ throws(BalanceFailure) in throw .refused }, undo: { _ in })
        )
        #expect(correction.placeholder == "3\(MoneyText.nonBreakingSpace)180\(MoneyText.nonBreakingSpace)000")
        #expect(correction.correction == nil)
        #expect(!correction.canSave)

        correction.type("3180000")
        #expect(correction.note == "Совпадает с Kapelka — исправлять нечего")
        #expect(!correction.canSave)

        correction.type("3230000")
        #expect(correction.correction == "+50\(MoneyText.nonBreakingSpace)000\(MoneyText.nonBreakingSpace)сум")
        #expect(correction.canSave)

        correction.type("0")
        #expect(correction.correction == "\(MoneyText.minus)3\(MoneyText.nonBreakingSpace)180\(MoneyText.nonBreakingSpace)000\(MoneyText.nonBreakingSpace)сум")
    }

    @Test("отрицательный остаток Kapelka в подсказке — с минусом")
    @MainActor
    func negativePlaceholder() {
        let correction = BalanceCorrection(
            target: BalanceTarget(id: "card", name: "Карта", currency: "UZS", balanceMinor: -2_500_000),
            adjuster: BalanceAdjuster(adjust: { _, _ throws(BalanceFailure) in throw .refused }, undo: { _ in })
        )
        #expect(correction.placeholder == "\(MoneyText.minus)25\(MoneyText.nonBreakingSpace)000")
    }

    @Test("сохранение: успех — корректировка; ошибка — причина в листе, набранное остаётся")
    @MainActor
    func save() async {
        let target = BalanceTarget(id: "card", name: "Карта", currency: "UZS", balanceMinor: 318_000_000)
        let failing = BalanceCorrection(target: target, adjuster: BalanceAdjuster(
            adjust: { _, _ throws(BalanceFailure) in throw .later(.offline) }, undo: { _ in }
        ))
        failing.type("3000000")
        await failing.save()
        #expect(failing.saved == nil)
        #expect(failing.problem == BalanceFailure.later(.offline).message)
        #expect(failing.typed == "3\(MoneyText.nonBreakingSpace)000\(MoneyText.nonBreakingSpace)000")
        failing.type("30000001")
        #expect(failing.problem == nil)

        let asked = Box<(String, Int)?>(nil)
        let working = BalanceCorrection(target: target, adjuster: BalanceAdjuster(
            adjust: { id, balance in
                asked.value = (id, balance)
                return BalanceAdjustment(moveId: "m", balanceMinor: balance, differenceMinor: balance - 318_000_000)
            },
            undo: { _ in }
        ))
        working.type("3000000")
        await working.save()
        #expect(asked.value?.0 == "card")
        #expect(asked.value?.1 == 300_000_000)
        #expect(working.saved?.differenceMinor == -18_000_000)
    }

    @Test("«Готово»: сверенный счёт показывает новый остаток и поправку, «Вернуть» удаляет корректировку")
    @MainActor
    func checksAndUndo() async {
        let undone = Box<[String]>([])
        let checks = BalanceChecks(adjuster: BalanceAdjuster(
            adjust: { _, _ throws(BalanceFailure) in throw .refused },
            undo: { id in undone.value.append(id) }
        ))
        checks.saved(BalanceAdjustment(moveId: "m1", balanceMinor: 300_000_000, differenceMinor: -18_000_000), for: "card")
        #expect(checks.balance(of: "card", counted: 318_000_000) == 300_000_000)
        #expect(checks.line(of: "card", currency: "UZS")
            == "Сверено · корректировка \(MoneyText.minus)180\(MoneyText.nonBreakingSpace)000\(MoneyText.nonBreakingSpace)сум")
        #expect(checks.savedCount == 1)

        await checks.undo("card")
        #expect(undone.value == ["m1"])
        #expect(checks.adjusted["card"] == nil)
        #expect(checks.balance(of: "card", counted: 318_000_000) == 318_000_000)
    }

    @Test("«Вернуть» без связи — корректировка остаётся, причина под счётом")
    @MainActor
    func undoFails() async {
        let checks = BalanceChecks(adjuster: BalanceAdjuster(
            adjust: { _, _ throws(BalanceFailure) in throw .refused },
            undo: { _ throws(BalanceFailure) in throw .later(.offline) }
        ))
        checks.saved(BalanceAdjustment(moveId: "m1", balanceMinor: 1, differenceMinor: 1), for: "card")
        await checks.undo("card")
        #expect(checks.adjusted["card"] != nil)
        #expect(checks.problems["card"] == BalanceFailure.later(.offline).message)
    }
}

/// A number the closures of a test count with.
private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var count: Int

    init(_ start: Int = 0) { count = start }

    var value: Int { lock.withLock { count } }
    func add() { lock.withLock { count += 1 } }
    func set(_ value: Int) { lock.withLock { count = value } }
}

private final class Box<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Value

    init(_ value: Value) { stored = value }

    var value: Value {
        get { lock.withLock { stored } }
        set { lock.withLock { stored = newValue } }
    }
}

private func waitUntil(_ condition: @Sendable () -> Bool) async throws {
    for _ in 0..<200 where !condition() {
        try await Task.sleep(for: .milliseconds(10))
    }
    #expect(condition())
}
