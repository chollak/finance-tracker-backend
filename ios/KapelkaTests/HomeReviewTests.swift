import Foundation
import Testing
@testable import Kapelka

/// «Проверить» on Home (#657): who gets in, «Ок» without a connection — «?» off through the queue, a payment marked
/// looked at — and a category chosen by hand taking «?» off in the same `PUT`.
@MainActor
@Suite("«Проверить» на главной (#657)")
struct HomeReviewTests {
    /// 2026-12-02 12:00 in Tashkent.
    private static let now = Date(timeIntervalSince1970: 1_796_194_800)

    private static func payment(_ id: String, date: String = "2026-12-01", deleted: Bool = false) -> CopyRecord {
        var record = CopyFixtures.record(id, seq: 0, description: "", merchant: "Korzinka", date: date)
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

    @Test("«?» любой давности и новые оплаты Apple Pay; просмотренные, старые, удалённые и обычные — нет")
    func whoGetsIn() {
        let records = [
            CopyFixtures.record("unsure-old", seq: 0, needsReview: true, date: "2025-03-01"),
            Self.payment("pay-new"),
            Self.payment("pay-seen"),
            Self.payment("pay-before-since", date: "2026-11-20"),
            Self.payment("pay-old", date: "2026-10-01"),
            Self.payment("pay-deleted", deleted: true),
            CopyFixtures.record("unsure-deleted", seq: 0, needsReview: true, deletedAt: "2026-12-01T10:00:00.000Z"),
            CopyFixtures.record("plain", seq: 0),
        ]
        let seen = ReviewSeen(owner: "1", since: Self.since("2026-11-25T00:00:00Z"), ids: ["pay-seen"])

        let review = Self.review(records, seen: seen)

        #expect(review.days.flatMap(\.rows).map(\.id) == ["pay-new", "unsure-old"])
        #expect(review.count == 2)
        #expect(review.title == "Проверить · 2")
        #expect(review.caption == "Новые оплаты Apple Pay и записи под вопросом")
        #expect(review.days.map(\.id) == ["2026-12-01", "2025-03-01"])
    }

    @Test("30 дней без взгляда — оплата уходит сама, даже если «с какого момента» раньше")
    func paymentWindow() {
        let review = Self.review([Self.payment("pay-old", date: "2026-10-20")], seen: ReviewSeen(owner: "1", since: 0, ids: []))

        #expect(review.isEmpty)
        #expect(review == .empty)
    }

    @Test("подпись — по тому, что в списке")
    func captions() {
        let none = ReviewSeen(owner: "1", since: 0, ids: [])
        #expect(Self.review([Self.payment("p")], seen: none).caption == "Новые оплаты Apple Pay")
        #expect(
            Self.review([CopyFixtures.record("u", seq: 0, needsReview: true)], seen: none).caption
                == "Записи под вопросом"
        )
    }

    @Test("причина в строке: оплата с «!» — счёт выбран сам, фраза — не уверен в разборе, новая оплата — просто новая (#715)")
    func reasons() {
        var guessed = Self.payment("pay-guessed")
        guessed.needsReview = true
        let review = Self.review(
            [guessed, Self.payment("pay-new"), CopyFixtures.record("phrase", seq: 0, needsReview: true)],
            seen: ReviewSeen(owner: "1", since: 0, ids: [])
        )
        #expect(review.reasons == ["pay-guessed": .accountGuessed, "pay-new": .newPayment, "phrase": .unsure])
        #expect(review.hasGuessedAccounts)
        #expect(HomeReview.Reason.accountGuessed.text == "Счёт выбран сам: карта не связана со счётом")
        let left = review.without(["pay-guessed"])
        #expect(left.reasons == ["pay-new": .newPayment, "phrase": .unsure])
        #expect(!left.hasGuessedAccounts)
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

    @Test("пакетная проверка: магазин от двух записей — одной строкой «Ок все», уходит с «Ок» строк (роадмап №3)")
    func merchants() {
        let review = Self.review(
            [
                Self.payment("k1"), Self.payment("k2", date: "2026-11-30"), Self.payment("k3", date: "2026-11-29"),
                CopyFixtures.record("u1", seq: 0, needsReview: true), CopyFixtures.record("u2", seq: 0, needsReview: true),
                CopyFixtures.record("once", seq: 0, needsReview: true, description: "такси"),
            ],
            seen: ReviewSeen(owner: "1", since: 0, ids: [])
        )
        #expect(review.merchants.map(\.name) == ["Korzinka", "кофе"])
        #expect(review.merchants[0].ids == ["k1", "k2", "k3"])
        #expect(review.merchants[0].caption == "3 записи · Продукты")
        // A rule needs a merchant (#918): «кофе» is the rows' note
        #expect(review.merchants.map(\.merchant) == ["Korzinka", nil])
        let left = review.without(["k1", "u1"])
        #expect(left.merchants.map(\.name) == ["Korzinka"])
        #expect(left.merchants[0].ids == ["k2", "k3"])
        #expect(left.merchants[0].merchant == "Korzinka")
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
        // A payment looked at is no edit: nothing more goes to the server
        #expect(await harness.queue.state().operations.count == 1)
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

    @Test("правка оплаты в «Записях» убирает её из «Проверить»")
    func editMarksSeen() async throws {
        let (harness, list, home, _) = try await seeded()
        defer { withExtendedLifetime(harness) {} }

        try await list.update("rec-pay", [.description: .string("молоко")])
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
    private static let review = HomeReview(days: [], count: 3, caption: "Новые оплаты Apple Pay")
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
    }
}
