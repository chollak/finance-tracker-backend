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

    @Test("остаток уже такой — повтор после потерянного ответа ничего не пишет и не ошибка; момент — по часам сервера")
    func alreadyMatches() async throws {
        let transport = FakeTransport([
            .http(400, body: Self.matches, headers: ["Date": "Sat, 05 Dec 2026 09:17:50 GMT"]),
        ])
        let adjustment = try await Self.client(transport).adjust(accountId: "card", balanceMinor: 314_000_000)
        #expect(adjustment.differenceMinor == 0)
        #expect(!adjustment.isWritten)
        #expect(adjustment.answeredAt == ISO8601DateFormatter().date(from: "2026-12-05T09:17:50Z"))

        let withoutHeader = try await Self.client(FakeTransport([.http(400, body: Self.matches)]))
            .adjust(accountId: "card", balanceMinor: 314_000_000)
        #expect(withoutHeader.answeredAt == nil)
        #expect(BalanceClient.httpDate("not a date") == nil)
    }

    @Test("без связи, без входа, чужой или скрытый счёт — понятная причина")
    func failures() async {
        let cases: [(FakeTransport.Reply, BalanceFailure)] = [
            (.failure(.notConnectedToInternet), .later(.offline)),
            (.failure(.timedOut), .later(.noAnswer)),
            (.http(401, body: "{}"), .signedOut),
            (.http(404, body: Self.notFound), .accountGone),
            (.http(400, body: Self.hidden), .accountHidden),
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
            client: Self.client(transport), waiting: { BalanceQueueMark(waiting: 0) }, send: { sent.add() }, sync: { synced.add() }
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
            client: Self.client(transport), waiting: { BalanceQueueMark(waiting: waiting.value) }, send: { waiting.set(0) }, sync: {}
        )
        _ = try await adjuster.adjust("card", 314_000_000)
        #expect(await transport.requests.count == 1)

        let stuck = BalanceAdjuster.live(client: Self.client(transport), waiting: { BalanceQueueMark(waiting: 3) }, send: {}, sync: {})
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
        #expect(BalanceQueueMark.of(state).waiting == 2)
        #expect(BalanceQueueMark.of(state).ids.count == 3)
    }

    // MARK: - After #669 (#670)

    @Test("пока корректировка шла, в очередь пришла запись — корректировка удаляется, лист просит сверить ещё раз")
    func recordArrivedTakesBack() async throws {
        let transport = FakeTransport([.http(201, body: Self.created), .http(200, body: #"{"success":true,"data":{}}"#)])
        let payment = UUID()
        let marks = Box<[BalanceQueueMark]>([
            BalanceQueueMark(waiting: 0, ids: []),
            // Apple Pay in the background, already sent by the time the answer came
            BalanceQueueMark(waiting: 0, ids: [payment]),
        ])
        let adjuster = BalanceAdjuster.live(
            client: Self.client(transport), waiting: { marks.value.removeFirst() }, send: {}, sync: {}
        )
        await #expect(throws: BalanceFailure.recordArrived) {
            try await adjuster.adjust("card", 314_000_000)
        }
        let requests = await transport.requests
        #expect(requests.map(\.httpMethod) == ["POST", "DELETE"])
        #expect(requests.last?.url?.path() == "/api/moves/move-1")
    }

    @Test("запись пришла, а удалить корректировку не вышло — она остаётся с предупреждением «сверьте ещё раз»")
    @MainActor
    func recordArrivedUndoFails() async throws {
        let transport = FakeTransport([.http(201, body: Self.created), .failure(.notConnectedToInternet)])
        let marks = Box<[BalanceQueueMark]>([BalanceQueueMark(waiting: 0), BalanceQueueMark(waiting: 1)])
        let adjuster = BalanceAdjuster.live(
            client: Self.client(transport), waiting: { marks.value.removeFirst() }, send: {}, sync: {}
        )
        let adjustment = try await adjuster.adjust("card", 314_000_000)
        #expect(adjustment.moveId == "move-1")
        #expect(adjustment.needsRecheck)

        let checks = BalanceChecks(adjuster: adjuster)
        checks.saved(adjustment, for: "card")
        #expect(checks.warning(of: "card") == "Пока сверяли, пришла новая запись — верните корректировку и сверьте ещё раз")
    }

    @Test("ничего не пришло — та же очередь после ответа не мешает")
    func nothingArrived() async throws {
        let transport = FakeTransport([.http(201, body: Self.created)])
        let same = BalanceQueueMark(waiting: 0, ids: [UUID()])
        let adjuster = BalanceAdjuster.live(client: Self.client(transport), waiting: { same }, send: {}, sync: {})
        let adjustment = try await adjuster.adjust("card", 314_000_000)
        #expect(!adjustment.needsRecheck)
        #expect(await transport.requests.count == 1)
    }

    @Test("повтор после потерянного ответа — «Вернуть» находит корректировку этого счёта, записанную только что")
    func repeatFindsToday() async throws {
        let transport = FakeTransport([.http(400, body: Self.matches)])
        let synced = Counter()
        let adjuster = BalanceAdjuster.live(
            client: Self.client(transport), waiting: { BalanceQueueMark(waiting: 0) }, send: {},
            sync: { synced.add() },
            writtenRecently: { accountId, _ in
                // Looked for only after the copy came up
                synced.value == 1 && accountId == "card" ? Self.move(id: "move-0", amount: -4_200_000) : nil
            }
        )
        let adjustment = try await adjuster.adjust("card", 314_000_000)
        #expect(adjustment == BalanceAdjustment(moveId: "move-0", balanceMinor: 314_000_000, differenceMinor: -4_200_000))
        #expect(adjustment.isWritten)

        let none = BalanceAdjuster.live(
            client: Self.client(FakeTransport([.http(400, body: Self.matches)])), waiting: { BalanceQueueMark(waiting: 0) },
            send: {}, sync: {}
        )
        let nothingFound = try await none.adjust("card", 314_000_000)
        #expect(!nothingFound.isWritten)
    }

    @Test("корректировка, записанная только что, — этого счёта, не удалённая, самая новая; утренняя — не эта сверка")
    func writtenRecently() {
        let now = Date(timeIntervalSince1970: 1_796_000_000)
        let moment = { (minutesAgo: Double) in
            ISO8601DateFormatter().string(from: now.addingTimeInterval(-minutesAgo * 60))
        }
        let moves = [
            Self.move(id: "morning", amount: 1, seq: 1, created: moment(300)),
            Self.move(id: "first", amount: 2, seq: 2, created: moment(3)),
            Self.move(id: "newest", amount: 3, seq: 5, created: moment(1)),
            Self.move(id: "other", amount: 4, account: "cash", seq: 6, created: moment(1)),
            Self.move(id: "deleted", amount: 5, seq: 7, deleted: true, created: moment(1)),
            Self.move(id: "transfer", amount: 6, kind: "transfer", seq: 8, created: moment(1)),
            Self.move(id: "no moment", amount: 7, seq: 9),
        ]
        #expect(BalanceAdjuster.writtenRecently(moves, accountId: "card", now: now)?.id == "newest")
        #expect(BalanceAdjuster.writtenRecently(moves, accountId: "usd", now: now) == nil)
        let morningOnly = [Self.move(id: "morning", amount: 1, seq: 1, created: moment(300))]
        #expect(BalanceAdjuster.writtenRecently(morningOnly, accountId: "card", now: now) == nil)
        // A quarter of an hour ahead is past the window too
        let ahead = [Self.move(id: "ahead", amount: 1, seq: 1, created: moment(-15))]
        #expect(BalanceAdjuster.writtenRecently(ahead, accountId: "card", now: now) == nil)
    }

    @Test("момент корректировки — как присылает сервер, с миллисекундами (#686)")
    func writtenRecentlyServerFormat() {
        let now = Date(timeIntervalSince1970: 1_796_000_000)
        let style = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        let created = now.addingTimeInterval(-90.123).formatted(style)
        #expect(created.contains("."))
        let moves = [Self.move(id: "lost answer", amount: 1, seq: 1, created: created)]
        #expect(BalanceAdjuster.writtenRecently(moves, accountId: "card", now: now)?.id == "lost answer")
    }

    @Test("повтор после потерянного ответа ищет корректировку по часам сервера, не телефона (#686)")
    func repeatUsesServerClock() async throws {
        let transport = FakeTransport([
            .http(400, body: Self.matches, headers: ["Date": "Sat, 05 Dec 2026 09:17:50 GMT"]),
        ])
        let looked = Box<[Date]>([])
        let adjuster = BalanceAdjuster.live(
            client: Self.client(transport), waiting: { BalanceQueueMark(waiting: 0) }, send: {}, sync: {},
            writtenRecently: { _, now in
                looked.value.append(now)
                return nil
            }
        )
        _ = try await adjuster.adjust("card", 314_000_000)
        #expect(looked.value == [ISO8601DateFormatter().date(from: "2026-12-05T09:17:50Z")!])
    }

    @Test("остаток уже совпал, а за время запроса пришла запись — удалять нечего, лист просит сверить ещё раз")
    func matchesButRecordArrived() async {
        let transport = FakeTransport([.http(400, body: Self.matches)])
        let marks = Box<[BalanceQueueMark]>([BalanceQueueMark(waiting: 0), BalanceQueueMark(waiting: 0, ids: [UUID()])])
        let adjuster = BalanceAdjuster.live(
            client: Self.client(transport), waiting: { marks.value.removeFirst() }, send: {}, sync: {}
        )
        await #expect(throws: BalanceFailure.recordArrived) {
            try await adjuster.adjust("card", 314_000_000)
        }
        #expect(await transport.requests.map(\.httpMethod) == ["POST"])
    }

    @Test("копия после сверки догоняется сразу, даже через секунду после прошлой синхронизации")
    func syncIsForced() async throws {
        let harness = try SyncHarness(pageLimit: 10)
        await harness.seedServer()
        #expect(await harness.sync.sync() == .synced)
        harness.clock.advance(by: 1)
        // The automatic one would be `.skipped` here, and «Вернуть» would look in the old copy
        #expect(await AppModel.syncAfterAdjustment(harness.sync) == .synced)
    }

    @Test("корректировка с предупреждением и неудачный «Вернуть» — хаптика предупреждения, не успеха")
    @MainActor
    func warningHaptic() async {
        let checks = BalanceChecks(adjuster: BalanceAdjuster(
            adjust: { _, _ throws(BalanceFailure) in throw .refused },
            undo: { _ throws(BalanceFailure) in throw .later(.offline) }
        ))
        var kept = BalanceAdjustment(moveId: "m1", balanceMinor: 1, differenceMinor: 1)
        kept.needsRecheck = true
        checks.saved(kept, for: "card")
        #expect(checks.savedCount == 0)
        #expect(checks.warningCount == 1)
        await checks.undo("card")
        #expect(checks.warningCount == 2)
    }

    @Test("старая корректировка возвращается (#976): удаляется на сервере, остаток счёта меньше на её сумму, второй раз не идёт")
    @MainActor
    func undoEarlier() async {
        let deleted = DeletedMoves()
        let checks = BalanceChecks(adjuster: BalanceAdjuster(
            adjust: { _, _ throws(BalanceFailure) in throw .refused },
            undo: { id throws(BalanceFailure) in await deleted.add(id) }
        ))
        let adjustment = StatementCommitted.EarlierAdjustment(id: "adj", date: "2026-12-05", amountMinor: -1_250_000)
        await checks.undoEarlier(adjustment, of: "cash")
        await checks.undoEarlier(adjustment, of: "cash")
        #expect(await deleted.ids == ["adj"])
        #expect(checks.balance(of: "cash", counted: 3_000_000) == 4_250_000)
        #expect(checks.balance(of: "tbc", counted: 10) == 10)
        // Checked after it: the typed balance
        checks.saved(BalanceAdjustment(moveId: "new", balanceMinor: 7, differenceMinor: 1), for: "cash")
        #expect(checks.balance(of: "cash", counted: 3_000_000) == 7)
    }

    @Test("старую корректировку вернуть не вышло — причина у счёта, хаптика предупреждения")
    @MainActor
    func undoEarlierFails() async {
        let checks = BalanceChecks(adjuster: BalanceAdjuster(
            adjust: { _, _ throws(BalanceFailure) in throw .refused },
            undo: { _ throws(BalanceFailure) in throw .later(.offline) }
        ))
        await checks.undoEarlier(.init(id: "adj", date: "2026-12-05", amountMinor: 5), of: "card")
        #expect(checks.returned.isEmpty)
        #expect(checks.problems["card"] != nil)
        #expect(checks.warningCount == 1)
    }

    @Test("скрытый счёт — понятная причина, а не «Сервер не принял»")
    func hiddenMessage() {
        #expect(BalanceFailure.accountHidden.message == "Счёт скрыт — сверить остаток можно только у видимого счёта")
    }

    @Test("лист считает поправку от свежего остатка копии, а не от момента открытия")
    @MainActor
    func freshBalance() async {
        let counted = Box(320_000_000)
        let correction = BalanceCorrection(
            target: BalanceTarget(id: "card", name: "Карта", currency: "UZS", balanceMinor: 318_000_000),
            adjuster: BalanceAdjuster(
                adjust: { _, _ throws(BalanceFailure) in throw .recordArrived }, undo: { _ in },
                balance: { $0 == "card" ? counted.value : nil }
            )
        )
        correction.type("3200000")
        #expect(correction.canSave)
        await correction.refresh()
        #expect(correction.target.balanceMinor == 320_000_000)
        #expect(correction.note == "Совпадает с Kapelka — исправлять нечего")
        #expect(!correction.canSave)

        // A failed «Сверить» reads it again: the record that came is in it now
        counted.value = 319_000_000
        correction.type("3180000")
        await correction.save()
        #expect(correction.problem == BalanceFailure.recordArrived.message)
        #expect(correction.target.balanceMinor == 319_000_000)
        #expect(correction.correction == "\(MoneyText.minus)10\(MoneyText.nonBreakingSpace)000\(MoneyText.nonBreakingSpace)сум")
    }

    @Test("длинный остаток при крупном шрифте уменьшается, чтобы влезть целиком")
    func fittingFont() {
        let long = "32\u{00A0}300\u{00A0}000"
        #expect(BalanceEntry.fontSize(base: 72, width: 0, text: long) == 72)
        #expect(BalanceEntry.fontSize(base: 48, width: 400, text: "3\u{00A0}180") == 48)
        let fitted = BalanceEntry.fontSize(base: 72, width: 300, text: long)
        #expect(fitted < 72)
        #expect(fitted * 0.66 * CGFloat(long.count) <= 300)
    }

    private static func move(
        id: String, amount: Int, account: String = "card", kind: String = "adjustment", date: String = "2026-12-06",
        seq: Int = 1, deleted: Bool = false, created: String? = nil
    ) -> CopyMove {
        CopyMove(
            id: id, kind: kind, fromAccountId: nil, toAccountId: account, fromAmountMinor: nil, toAmountMinor: amount,
            dealRateMinor: nil, cbuRateMinor: nil, date: date, note: nil, createdAt: created,
            deletedAt: deleted ? "2026-12-06T10:00:00.000Z" : nil, seq: seq
        )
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

/// The moves «Вернуть» deleted, in order (#976).
private actor DeletedMoves {
    private(set) var ids: [String] = []

    func add(_ id: String) {
        ids.append(id)
    }
}
