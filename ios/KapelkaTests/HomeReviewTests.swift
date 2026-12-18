import Foundation
import Testing
@testable import Kapelka

/// «Проверить» on Home (#657, #920): only records under «!» get in, «Ок» without a connection takes «!» off through the
/// queue, and a category chosen by hand takes it off in the same `PUT`.
@MainActor
@Suite("«Проверить» на главной (#657)")
struct HomeReviewTests {
    /// 2026-12-02 12:00 in Tashkent.
    private static let now = Date(timeIntervalSince1970: 1_796_194_800)

    /// A card payment the server put «!» on (#920) — `flagged: false` is one with nothing doubtful.
    private static func payment(
        _ id: String, date: String = "2026-12-01", deleted: Bool = false, flagged: Bool = true, merchant: String = "Korzinka"
    ) -> CopyRecord {
        var record = CopyFixtures.record(id, seq: 0, needsReview: flagged, description: "", merchant: merchant, date: date)
        record.source = HomeReview.applePay
        if deleted { record.deletedAt = "\(date)T10:00:00.000Z" }
        return record
    }

    private static func review(_ records: [CopyRecord], seen: ReviewSeen) -> HomeReview {
        HomeReview.make(
            records, categories: [CopyFixtures.category(CopyFixtures.food, seq: 1, name: "Продукты")],
            accounts: [CopyFixtures.account(seq: 1)], seen: seen, now: now, calendar: HomeSummary.tashkent
        )
    }

    private static func since(_ text: String) -> Int {
        ServerMoment.second(text) ?? 0
    }

    // MARK: Who gets in

    @Test("только «!» любой давности: оплата без «!», удалённые и обычные — нет (#920)")
    func whoGetsIn() {
        let records = [
            CopyFixtures.record("unsure-old", seq: 0, needsReview: true, date: "2025-03-01"),
            Self.payment("pay-flagged"),
            Self.payment("pay-plain", flagged: false),
            Self.payment("pay-deleted", deleted: true),
            CopyFixtures.record("unsure-deleted", seq: 0, needsReview: true, deletedAt: "2026-12-01T10:00:00.000Z"),
            CopyFixtures.record("plain", seq: 0),
        ]

        let review = Self.review(records, seen: ReviewSeen(owner: "1", since: 0, ids: []))

        #expect(review.days.flatMap(\.rows).map(\.id) == ["pay-flagged", "unsure-old"])
        #expect(review.count == 2)
        #expect(review.title == "Проверить · 2")
        #expect(review.caption == "Оплаты и записи, в которых я не уверен")
        #expect(review.days.map(\.id) == ["2026-12-01", "2025-03-01"])
    }

    @Test("новая оплата без «!» не спрашивается, даже не просмотренная (#920)")
    func plainPaymentNotAsked() {
        let review = Self.review([Self.payment("pay-new", flagged: false)], seen: ReviewSeen(owner: "1", since: 0, ids: []))

        #expect(review == .empty)
    }

    @Test("подпись — по тому, что в списке")
    func captions() {
        let none = ReviewSeen(owner: "1", since: 0, ids: [])
        #expect(Self.review([Self.payment("p")], seen: none).caption == "Оплаты, в которых я не уверен")
        #expect(
            Self.review([CopyFixtures.record("u", seq: 0, needsReview: true)], seen: none).caption
                == "Записи под вопросом"
        )
    }

    @Test("одна причина у всех — над списком один раз, разные — в каждой строке (#968)")
    func sharedReason() {
        let none = ReviewSeen(owner: "1", since: 0, ids: [])
        let phrases = Self.review(
            [CopyFixtures.record("a", seq: 0, needsReview: true), CopyFixtures.record("b", seq: 0, needsReview: true)],
            seen: none
        )
        #expect(phrases.sharedReason == .unsure)
        let mixed = Self.review([CopyFixtures.record("a", seq: 0, needsReview: true), Self.payment("p")], seen: none)
        #expect(mixed.sharedReason == nil)
        let one = Self.review([CopyFixtures.record("a", seq: 0, needsReview: true)], seen: none)
        #expect(one.sharedReason == nil)
    }

    @Test("причина в строке: проезд — сумма из настроек, оплата — категория и счёт, фраза — не уверен (#715, #920)")
    func reasons() {
        let review = Self.review(
            [
                Self.payment("pay"), Self.payment("fare", merchant: Payment.transitMerchant),
                CopyFixtures.record("phrase", seq: 0, needsReview: true),
            ],
            seen: ReviewSeen(owner: "1", since: 0, ids: [])
        )
        #expect(review.reasons == ["pay": .payment, "fare": .fare, "phrase": .unsure])
        #expect(review.hasPayments)
        #expect(HomeReview.Reason.fare.text == "Сумма проезда из настроек — подтвердите один раз")
        let left = review.without(["pay", "fare"])
        #expect(left.reasons == ["phrase": .unsure])
        #expect(!left.hasPayments)
    }

    @Test("оплата без суммы — «Apple Pay не прислал сумму», в другой валюте — «Валюта не UZS» (#986)")
    func pendingReasons() {
        var noAmount = Self.payment("zero", merchant: "")
        noAmount.amountMinor = 0
        noAmount.description = "Apple Pay не прислал сумму · 09:47"
        var foreign = Self.payment("eur", merchant: "ZARA")
        foreign.amountMinor = 0
        foreign.description = "Валюта не UZS: 12,50 EUR · 13:05"
        let review = Self.review([noAmount, foreign], seen: ReviewSeen(owner: "1", since: 0, ids: []))
        #expect(review.reasons == ["zero": .noAmount, "eur": .foreignCurrency])
        #expect(HomeReview.Reason.noAmount.text == "Apple Pay не прислал сумму — впишите её")
        #expect(HomeReview.Reason.foreignCurrency.text == "Валюта не UZS — впишите сумму в сумах")
    }

    @Test("строка «Ок» уходит сразу, пустой день — с ней")
    func withoutRow() {
        let review = Self.review(
            [Self.payment("p1"), CopyFixtures.record("u", seq: 0, needsReview: true, date: "2026-11-30")],
            seen: ReviewSeen(owner: "1", since: 0, ids: [])
        )

        let left = review.without(["p1"])

        #expect(left.count == 1)
        #expect(left.days.map(\.id) == ["2026-11-30"])
        #expect(review.without(["p1", "u"]) == .empty)
    }

    @Test("память: другой аккаунт начинает заново, просмотренные хранятся и ограничены")
    func memory() throws {
        let defaults = try #require(UserDefaults(suiteName: "657-review-\(UUID())"))
        let memory = DefaultsReviewMemory(defaults: defaults)

        let first = memory.seen(owner: "1", now: Self.now)
        memory.markSeen("pay-1")
        memory.markSeen("pay-1")
        #expect(memory.seen(owner: "1", now: Self.now.addingTimeInterval(60)) == ReviewSeen(
            owner: "1", since: first.since, ids: ["pay-1"]
        ))

        let other = memory.seen(owner: "2", now: Self.now.addingTimeInterval(120))
        #expect(other.ids.isEmpty)
        #expect(other.since == first.since + 120)

        for index in 0...ReviewSeen.limit {
            memory.markSeen("p\(index)")
        }
        let kept = memory.seen(owner: "2", now: Self.now).ids
        #expect(kept.count == ReviewSeen.limit)
        #expect(!kept.contains("p0"))
    }

    // MARK: «Ок» without a connection

    private func seeded(
        wait: @escaping @Sendable (Duration) async -> Void = { _ in }
    ) async throws -> (OfflineHarness, RecordsList, HomeModel, KeptReviewMemory) {
        let harness = try OfflineHarness()
        try await harness.seeded([
            CopyFixtures.record("rec-unsure", seq: 0, needsReview: true),
            Self.payment("rec-pay"),
            CopyFixtures.record("rec-plain", seq: 0, date: "2026-11-30"),
        ])
        let list = harness.makeList(wait: wait)
        await list.reload()
        let memory = KeptReviewMemory(since: 0)
        list.reviewMemory = memory
        let home = HomeModel(copy: harness.copy, memory: MemoryBalanceCheck(), review: memory, now: { [now = Self.now] in now })
        await home.reload()
        return (harness, list, home, memory)
    }

    private func review(_ home: HomeModel) -> HomeReview? {
        guard case let .ready(summary) = home.state else { return nil }
        return summary.review
    }

    @Test("«Ок» без связи: «?» снимается правкой в очереди, оплата — отметкой; «Проверить» пустеет")
    func confirmOffline() async throws {
        let (harness, list, home, _) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        #expect(review(home)?.days.flatMap(\.rows).map(\.id).sorted() == ["rec-pay", "rec-unsure"])

        await home.confirmReview("rec-unsure", by: list.confirmReview)

        #expect(review(home)?.days.flatMap(\.rows).map(\.id) == ["rec-pay"])
        #expect(list.record(id: "rec-unsure")?.needsReview == false)
        let operations = await harness.queue.state().operations
        #expect(operations.count == 1)
        guard case let .edit(edit)? = operations.first?.action else {
            Issue.record("not an edit")
            return
        }
        #expect(operations.first?.recordId == "rec-unsure")
        #expect(edit.changes == [.needsReview: .bool(false)])
        #expect(edit.expected[.needsReview] == .bool(true))

        await home.confirmReview("rec-pay", by: list.confirmReview)

        #expect(review(home)?.isEmpty == true)
        // The payment's «!» goes to the server too: the next one like it comes without (#920)
        #expect(await harness.queue.state().operations.count == 2)
    }

    @Test("«Ок» — «Проверено · Отменить»; два «Ок» подряд — «Проверено 2»; «Отменить» возвращает обе строки (аудит UI/UX)")
    func undoConfirm() async throws {
        // The bar stays until the test says so: «Отменить» is pressed within its 5 s
        let timer = ManualTimer()
        let (harness, list, home, _) = try await seeded(wait: timer.onMain)
        defer { withExtendedLifetime(harness) {} }
        list.reviewUndone = { await home.reload() }

        await home.confirmReview("rec-unsure", by: list.confirmReview)
        #expect(list.notice?.confirmed?.label == "Проверено")
        await home.confirmReview("rec-pay", by: list.confirmReview)
        #expect(list.notice?.confirmed?.label == "Проверено 2")
        #expect(review(home)?.isEmpty == true)

        await list.undoConfirmed()

        #expect(list.notice == nil)
        #expect(list.record(id: "rec-unsure")?.needsReview == true)
        #expect(review(home)?.days.flatMap(\.rows).map(\.id).sorted() == ["rec-pay", "rec-unsure"])
    }

    @Test("категория оплаты в «Записях» снимает «!» и убирает её из «Проверить» (#920)")
    func editTakesOff() async throws {
        let (harness, list, home, _) = try await seeded()
        defer { withExtendedLifetime(harness) {} }

        await list.chooseCategory(CopyFixtures.cafe, of: "rec-pay")
        await home.reload()

        #expect(review(home)?.days.flatMap(\.rows).map(\.id) == ["rec-unsure"])
    }

    @Test("«Ок» не прошёл — строка возвращается в «Проверить» (#674)")
    func failedConfirmComesBack() async throws {
        let (harness, _, home, _) = try await seeded()
        defer { withExtendedLifetime(harness) {} }

        // The confirmation changes nothing, as an edit that did not go into the queue
        await home.confirmReview("rec-pay", by: { _ in })

        #expect(review(home)?.days.flatMap(\.rows).map(\.id).sorted() == ["rec-pay", "rec-unsure"])
    }

    @Test("в память «просмотрено» попадают только оплаты Apple Pay (#674)")
    func onlyPaymentsRemembered() async throws {
        let (harness, list, _, memory) = try await seeded()
        defer { withExtendedLifetime(harness) {} }

        try await list.update("rec-plain", [.description: .string("хлеб")])
        await list.confirmReview("rec-unsure")
        try await list.update("rec-pay", [.description: .string("молоко")])

        #expect(memory.seen(owner: CopyFixtures.owner, now: Self.now).ids == ["rec-pay"])
    }

    @Test("правка оплаты не легла в очередь — оплата не отмечена просмотренной (#674)")
    func failedEditForgotten() async throws {
        let (harness, list, _, memory) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        // The queue's file cannot be written: a folder with a file in it stands in its place
        let file = harness.queues.store.fileURL
        try? FileManager.default.removeItem(at: file)
        try FileManager.default.createDirectory(at: file, withIntermediateDirectories: false)
        try Data("x".utf8).write(to: file.appending(path: "blocker"))

        await #expect(throws: RecordsFailure.self) {
            try await list.update("rec-pay", [.description: .string("молоко")])
        }

        #expect(memory.seen(owner: CopyFixtures.owner, now: Self.now).ids.isEmpty)
    }

    @Test("две правки оплаты в «Записях» сразу: первая не легла, вторая легла — отметка остаётся (#686)")
    func concurrentEditsKeepMark() async throws {
        let (harness, list, _, memory) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        // The queue's file cannot be written: the first edit, which marks the payment, does not go in; the second
        // puts back what the payment has, so it needs no file and goes through
        let file = harness.queues.store.fileURL
        try? FileManager.default.removeItem(at: file)
        try FileManager.default.createDirectory(at: file, withIntermediateDirectories: false)
        try Data("x".utf8).write(to: file.appending(path: "blocker"))

        // Both begin on the main actor before either ends: the first waits for the copy off it
        let first = Task { try await list.update("rec-pay", [.description: .string("молоко")]) }
        let second = Task { try await list.update("rec-pay", [.merchant: .string("Korzinka")]) }
        await #expect(throws: RecordsFailure.self) { try await first.value }
        try await second.value

        #expect(memory.seen(owner: CopyFixtures.owner, now: Self.now).ids == ["rec-pay"])
    }

    @Test("две правки оплаты сразу: первая не легла, вторая легла — отметка остаётся (#679)")
    func secondEditKeepsMark() {
        var holds = SeenMarkHolds()
        // The first marks it, the second finds it marked
        holds.begin("pay-1", placed: true)
        holds.begin("pay-1", placed: false)

        let ended1 = holds.end("pay-1", wentIn: true)
        #expect(ended1 == false)
        let ended2 = holds.end("pay-1", wentIn: false)
        #expect(ended2 == false)
    }

    @Test("отметка уходит, только когда все правки, которые её поставили, не легли (#679)")
    func markGoesWhenAllFailed() {
        var holds = SeenMarkHolds()
        holds.begin("pay-1", placed: true)
        holds.begin("pay-1", placed: false)
        // The first one over is not the last: the other may still go in
        let ended3 = holds.end("pay-1", wentIn: false)
        #expect(ended3 == false)
        let ended4 = holds.end("pay-1", wentIn: false)
        #expect(ended4 == true)

        // Looked at before the edit: its failure takes nothing back
        holds.begin("pay-1", placed: false)
        let ended5 = holds.end("pay-1", wentIn: false)
        #expect(ended5 == false)

        // Alone and failed: as before #679
        holds.begin("pay-2", placed: true)
        let ended6 = holds.end("pay-2", wentIn: false)
        #expect(ended6 == true)
        // Over: an edit after it starts anew
        holds.begin("pay-2", placed: true)
        let ended7 = holds.end("pay-2", wentIn: true)
        #expect(ended7 == false)
    }

    @Test("память читается из UserDefaults один раз: дальше — из кэша (#674)")
    func memoryCached() throws {
        let defaults = try #require(UserDefaults(suiteName: "674-review-\(UUID())"))
        let memory = DefaultsReviewMemory(defaults: defaults)
        _ = memory.seen(owner: "1", now: Self.now)
        memory.markSeen("pay-1")

        // Changed behind its back: the memory goes on with what it holds, and writes it whole on the next change
        defaults.removeObject(forKey: "homeReview.seen")
        #expect(memory.seen(owner: "1", now: Self.now).ids == ["pay-1"])

        memory.markSeen("pay-2")
        memory.forget("pay-1")
        let again = DefaultsReviewMemory(defaults: defaults)
        #expect(again.seen(owner: "1", now: Self.now.addingTimeInterval(60)).ids == ["pay-2"])
    }

    @Test("категория из меню снимает «?» тем же PUT; у записи без «?» поле не шлётся")
    func categoryClearsReview() async throws {
        let (harness, list, _, _) = try await seeded()
        defer { withExtendedLifetime(harness) {} }

        await list.chooseCategory(CopyFixtures.cafe, of: "rec-unsure")
        await list.chooseCategory(CopyFixtures.cafe, of: "rec-plain")

        let edits = await harness.queue.state().operations.compactMap { operation -> (String, CopyEdit)? in
            guard case let .edit(edit) = operation.action else { return nil }
            return (operation.recordId, edit)
        }
        #expect(edits.first { $0.0 == "rec-unsure" }?.1.changes == [
            .categoryId: .string(CopyFixtures.cafe), .needsReview: .bool(false),
        ])
        #expect(edits.first { $0.0 == "rec-plain" }?.1.changes == [.categoryId: .string(CopyFixtures.cafe)])
    }

    @Test("категория в карточке снимает «?»; вернул прежнюю — «?» тот же")
    func cardCategoryClearsReview() async throws {
        let (harness, list, _, _) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        list.openCard(for: "rec-unsure")
        let card = try #require(list.card)

        card.chooseCategory(CopyFixtures.cafe)
        #expect(card.changes == [.categoryId: .string(CopyFixtures.cafe), .needsReview: .bool(false)])

        list.openCard(for: "rec-unsure")
        let again = try #require(list.card)
        again.chooseCategory(CopyFixtures.food)
        #expect(again.changes.isEmpty)
    }
}

@MainActor
@Suite("«Нужно внимание» на главной (#815)")
struct HomeAttentionTests {
    private static let review = HomeReview(days: [], count: 3, caption: "Оплаты, в которых я не уверен")
    private static let soon = RegularSoon(id: "net", name: "Интернет", when: "Завтра", amount: "≈ 150 000 сум",
                                          letter: "И", color: "sky")

    @Test("строка «Проверить N записей» склоняется")
    func line() {
        #expect(HomeReview(days: [], count: 1, caption: "").line == "Проверить 1 запись")
        #expect(Self.review.line == "Проверить 3 записи")
        #expect(HomeReview(days: [], count: 11, caption: "").line == "Проверить 11 записей")
    }

    @Test("карточка — когда есть что проверить, очередь или «Скоро»; ничего нет — карточки нет")
    func shows() {
        #expect(!HomeAttentionCard.shows(review: .empty, queued: nil, soon: []))
        #expect(HomeAttentionCard.shows(review: Self.review, queued: nil, soon: []))
        #expect(HomeAttentionCard.shows(review: .empty, queued: "2 в очереди", soon: []))
        #expect(HomeAttentionCard.shows(review: .empty, queued: nil, soon: [Self.soon]))
        #expect(HomeAttentionCard.soonLimit == 2)
        #expect(HomeAttentionCard.shows(review: .empty, queued: nil, soon: [], statementDue: true))
        #expect(HomeAttentionCard.shows(review: .empty, queued: nil, soon: [], opening: true))
        #expect(HomeAttentionCard.shows(review: .empty, queued: nil, soon: [], notices: true))
    }

    private static func card(_ balances: [Int], main: Int? = nil) -> HomeSummary.Card {
        let lines = balances.enumerated().map { index, minor in
            HomeSummary.AccountLine(
                id: "a\(index)", label: "Счёт \(index)", value: MoneyText.format(minor: minor, currency: "UZS"),
                currency: "UZS", balanceMinor: minor
            )
        }
        return HomeSummary.Card(
            title: "Всего на счетах", amount: "0", unit: "сум", accountsLine: nil, accounts: lines,
            main: main.map { lines[$0] }, missingRateNote: nil, share: .hint("")
        )
    }

    @Test("«Сколько сейчас на счёте?» (#939): нет записей, главный счёт на нуле и не сверен")
    func openingAccount() {
        let none: (String) -> Bool = { _ in false }
        #expect(HomeAttentionCard.openingAccount(card: Self.card([0, 500]), hasRecords: false, checked: none)?.id == "a0")
        #expect(HomeAttentionCard.openingAccount(card: Self.card([500, 0], main: 1), hasRecords: false, checked: none)?.id == "a1")
        #expect(HomeAttentionCard.openingAccount(card: Self.card([0]), hasRecords: true, checked: none) == nil)
        #expect(HomeAttentionCard.openingAccount(card: Self.card([500]), hasRecords: false, checked: none) == nil)
        #expect(HomeAttentionCard.openingAccount(card: Self.card([0]), hasRecords: false, checked: { $0 == "a0" }) == nil)
        #expect(HomeAttentionCard.openingAccount(card: Self.card([]), hasRecords: false, checked: none) == nil)
    }

    @Test("«Включить уведомления» (#939): iOS ещё не спрашивал и уже есть записи")
    func asksNotices() {
        #expect(HomeAttentionCard.asksNotices(notDetermined: true, hasRecords: true))
        #expect(!HomeAttentionCard.asksNotices(notDetermined: true, hasRecords: false))
        #expect(!HomeAttentionCard.asksNotices(notDetermined: false, hasRecords: true))
    }

    @Test("«Сверить с банком» (#938): неделя после сверки; не сверялся — когда есть записи")
    func statementDue() {
        let now = Date(timeIntervalSince1970: 1_796_000_000)
        let day: TimeInterval = 24 * 60 * 60
        #expect(!HomeAttentionCard.statementDue(lastReview: now - 6 * day, hasRecords: true, now: now))
        #expect(HomeAttentionCard.statementDue(lastReview: now - 7 * day, hasRecords: true, now: now))
        #expect(HomeAttentionCard.statementDue(lastReview: nil, hasRecords: true, now: now))
        #expect(!HomeAttentionCard.statementDue(lastReview: nil, hasRecords: false, now: now))
    }
}
