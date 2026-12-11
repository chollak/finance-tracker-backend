import Foundation
import Testing
@testable import Kapelka

/// The body of `/commit` from the review and the answers (#628), and the card → account memory.
@Suite("Выписка: тело записи и счета карт")
struct StatementCommitPlanTests {
    private func review() throws -> StatementReview {
        let json = StatementBodies.review(
            already: [#"{"operation":\#(StatementBodies.operation("tbc:0")),"accountId":"card","match":{"kind":"record","id":"r","source":"apple_pay","by":"time"}}"#],
            new: [
                StatementBodies.newItem(StatementBodies.operation("tbc:1", merchant: "KORZINKA"), category: StatementBodies.category("food", "Продукты")),
                StatementBodies.newItem(StatementBodies.operation("tbc:2", merchant: "  "), category: StatementBodies.category("cafe", "Кафе", sure: false)),
            ],
            transfer: [StatementBodies.transferItem(
                [StatementBodies.operation("tbc:3", kind: "own_transfer"),
                 StatementBodies.operation("payme:aa:1", card: "0937", source: "payme", direction: "credit", kind: "own_transfer")],
                from: "card", to: "uzcard", amount: 50_000_000
            )],
            ask: [
                StatementBodies.askItem(StatementBodies.operation("tbc:4", amount: 500, kind: "card_transfer"), reason: "card_transfer"),
                StatementBodies.askItem(StatementBodies.operation("tbc:5", amount: 600, direction: "credit", kind: "card_transfer"), reason: "card_transfer"),
                StatementBodies.askItem(StatementBodies.operation("tbc:6", amount: 700, direction: "credit", kind: "card_transfer"), reason: "card_transfer"),
                StatementBodies.askItem(StatementBodies.operation("payme:bb:1", source: "payme"), reason: "maybe_bank_copy"),
                StatementBodies.askItem(StatementBodies.operation("tbc:7"), account: nil, reason: "no_account"),
                StatementBodies.askItem(StatementBodies.operation("tbc:8"), reason: "no_category"),
            ],
            skip: [#"{"operation":\#(StatementBodies.operation("tbc:9", status: "pending")),"reason":"pending"}"#]
        )
        return try StatementBodies.decode(StatementReview.self, data: json)
    }

    @Test("комментарий строки уходит заметкой записи и перемещения; пустой — нет; переносится при новой проверке (#712)")
    func notes() throws {
        var decisions = StatementDecisions()
        decisions.notes["tbc:1"] = "  сидел с коллегами  "
        decisions.notes["tbc:2"] = "   "
        decisions.notes["tbc:4"] = "вернул долг"
        decisions.answers["tbc:4"] = .move(otherAccountId: "cash")
        decisions.notes["tbc:8"] = String(repeating: "я", count: 250)
        decisions.answers["tbc:8"] = .record(type: .expense, categoryId: "food", accountId: "card")

        let body = StatementCommitPlan.body(try review(), decisions)
        #expect(body.records.first { $0.externalId == "tbc:1" }?.note == "сидел с коллегами")
        #expect(body.records.first { $0.externalId == "tbc:2" }?.note == nil)
        #expect(body.records.first { $0.externalId == "tbc:8" }?.note?.count == StatementCommitPlan.textLimit)
        #expect(body.moves.first { $0.externalIds == ["tbc:4"] }?.note == "вернул долг")

        let kept = decisions.carried(from: try review(), to: try review())
        #expect(kept.notes["tbc:1"] == decisions.notes["tbc:1"])
        #expect(kept.notes["tbc:4"] == "вернул долг")
    }

    @Test("«уже есть» по времени и дню уходит парами строка → запись (#919); по номеру — нет; 409 и части их учитывают")
    func matched() throws {
        let json = StatementBodies.review(already: [
            #"{"operation":\#(StatementBodies.operation("tbc:0")),"accountId":"card","match":{"kind":"record","id":"r","source":"apple_pay","by":"time"}}"#,
            #"{"operation":\#(StatementBodies.operation("tbc:1")),"accountId":"card","match":{"kind":"move","id":"m","source":null,"by":"day"}}"#,
            #"{"operation":\#(StatementBodies.operation("tbc:2")),"accountId":"card","match":{"kind":"record","id":"x","source":"statement","by":"external_id"}}"#,
        ])
        let body = StatementCommitPlan.body(try StatementBodies.decode(StatementReview.self, data: json), StatementDecisions())
        #expect(body.matched == [
            .init(externalId: "tbc:0", kind: "record", targetId: "r"), .init(externalId: "tbc:1", kind: "move", targetId: "m"),
        ])
        #expect(body.count == 0)
        #expect(!body.isEmpty)
        #expect(body.matchedOnly.matched.count == 2)
        #expect(body.removing("tbc:0").matched.map(\.externalId) == ["tbc:1"])
        #expect(StatementCommitPlan.chunks(body, max: 1).map(\.matched.count) == [1, 1])
    }

    @Test("новые с категорией (своей, если сменили), перемещения, отвеченные вопросы; «уже есть», «пропущено» и без ответа — нет")
    func body() throws {
        var decisions = StatementDecisions()
        decisions.categories["tbc:2"] = "home"
        decisions.answers["tbc:4"] = .move(otherAccountId: "cash")
        decisions.answers["tbc:5"] = .move(otherAccountId: "cash")
        decisions.answers["tbc:6"] = .record(type: .income, categoryId: "salary", accountId: "card")
        decisions.answers["payme:bb:1"] = .skip
        decisions.answers["tbc:7"] = .record(type: .expense, categoryId: "food", accountId: "uzcard")

        let body = StatementCommitPlan.body(try review(), decisions)
        #expect(body.records == [
            .init(externalId: "tbc:1", type: .expense, amountMinor: 1_864_000, accountId: "card", categoryId: "food",
                  occurredAt: "2026-11-21T08:02:00+05:00", merchant: "KORZINKA", note: nil),
            .init(externalId: "tbc:2", type: .expense, amountMinor: 1_864_000, accountId: "card", categoryId: "home",
                  occurredAt: "2026-11-21T08:02:00+05:00", merchant: nil, note: nil),
            .init(externalId: "tbc:6", type: .income, amountMinor: 700, accountId: "card", categoryId: "salary",
                  occurredAt: "2026-11-21T08:02:00+05:00", merchant: "DEMO MARKET", note: nil),
            .init(externalId: "tbc:7", type: .expense, amountMinor: 1_864_000, accountId: "uzcard", categoryId: "food",
                  occurredAt: "2026-11-21T08:02:00+05:00", merchant: "DEMO MARKET", note: nil),
        ])
        #expect(body.moves == [
            .init(externalIds: ["tbc:3", "payme:aa:1"], fromAccountId: "card", toAccountId: "uzcard", amountMinor: 50_000_000,
                  occurredAt: "2026-11-26T10:02:00+05:00", note: nil),
            // A debit goes to the other account, a credit comes from it
            .init(externalIds: ["tbc:4"], fromAccountId: "card", toAccountId: "cash", amountMinor: 500,
                  occurredAt: "2026-11-21T08:02:00+05:00", note: nil),
            .init(externalIds: ["tbc:5"], fromAccountId: "cash", toAccountId: "card", amountMinor: 600,
                  occurredAt: "2026-11-21T08:02:00+05:00", note: nil),
        ])

        // The JSON the server reads: `note` and an empty merchant are left out, not "null"
        let json = try #require(try JSONSerialization.jsonObject(with: try JSONEncoder().encode(body)) as? [String: Any])
        let records = try #require(json["records"] as? [[String: Any]])
        #expect(records[0].keys.sorted() == ["accountId", "amountMinor", "categoryId", "externalId", "merchant", "occurredAt", "type"])
        #expect(records[0]["type"] as? String == "expense")
    }

    @Test("409: позиция с этой операцией уходит из тела — запись или перемещение целиком")
    func removing() throws {
        let body = StatementCommitPlan.body(try review(), StatementDecisions())
        #expect(body.count == 3)
        #expect(body.removing("payme:aa:1").moves.isEmpty)
        #expect(body.removing("tbc:1").records.map(\.externalId) == ["tbc:2"])
        #expect(body.removing("tbc:404") == body)
    }

    @Test("длинный магазин режется по длине JavaScript — 200 единиц UTF-16")
    func merchantCut() {
        #expect(StatementCommitPlan.cut(String(repeating: "я", count: 250)).count == 200)
        let emoji = StatementCommitPlan.cut(String(repeating: "😀", count: 150))
        #expect(emoji.utf16.count == 200)
        #expect(emoji.count == 100)
    }

    @Test("тело записи режет магазин до 200 — иначе сервер отвечает 400 на весь запрос (#639)")
    func bodyCutsMerchant() throws {
        let long = String(repeating: "Ш", count: 149) + " " + String(repeating: "😀", count: 100)
        let json = StatementBodies.review(new: [StatementBodies.newItem(
            StatementBodies.operation("tbc:1", merchant: "  \(long)  "), category: StatementBodies.category("food", "Продукты")
        )])
        let body = StatementCommitPlan.body(try StatementBodies.decode(StatementReview.self, data: json), StatementDecisions())
        let merchant = try #require(body.records.first?.merchant)
        #expect(merchant.utf16.count <= StatementCommitPlan.textLimit)
        #expect(merchant.hasPrefix(String(repeating: "Ш", count: 149)))
        // An emoji is never split in half: what is left is whole letters
        #expect(merchant.utf16.count == 200)
    }

    /// One review of a new row `tbc:1` and a question `tbc:2`, as the server may give it on «Проверить» again.
    private func carryReview(newType: String = "expense", askAccount: String? = "card", askReason: String = "card_transfer")
        throws -> StatementReview {
        try StatementBodies.decode(StatementReview.self, data: StatementBodies.review(
            new: [StatementBodies.newItem(StatementBodies.operation("tbc:1", direction: newType == "income" ? "credit" : "debit"),
                                          type: newType, category: StatementBodies.category("food", "Продукты"))],
            ask: [StatementBodies.askItem(StatementBodies.operation("tbc:2", kind: "card_transfer"), account: askAccount,
                                          reason: askReason)]
        ))
    }

    private var answered: StatementDecisions {
        StatementDecisions(categories: ["tbc:1": "cafe"],
                           answers: ["tbc:1": .skip, "tbc:2": .move(otherAccountId: "uzcard")])
    }

    @Test("снова «Проверить»: та же сверка — все ответы на месте (#639)")
    func carriedSame() throws {
        let review = try carryReview()
        #expect(answered.carried(from: review, to: review) == answered)
    }

    @Test("снова «Проверить»: вопрос на другом счёте или по другой причине — ответ не переносится (#639)")
    func carriedAskChanged() throws {
        let old = try carryReview()
        let otherAccount = answered.carried(from: old, to: try carryReview(askAccount: "humo"))
        #expect(otherAccount.answers["tbc:2"] == nil)
        #expect(otherAccount.categories["tbc:1"] == "cafe")
        let otherReason = answered.carried(from: old, to: try carryReview(askReason: "no_counterpart"))
        #expect(otherReason.answers["tbc:2"] == nil)
        #expect(otherReason.answers["tbc:1"] == .skip)
    }

    @Test("снова «Проверить»: новая строка другого типа — ни категории, ни «Не записывать» (#639)")
    func carriedNewTypeChanged() throws {
        let carried = answered.carried(from: try carryReview(), to: try carryReview(newType: "income"))
        #expect(carried.categories["tbc:1"] == nil)
        #expect(carried.answers["tbc:1"] == nil)
        #expect(carried.answers["tbc:2"] == .move(otherAccountId: "uzcard"))
    }

    @Test("больше 2000 позиций — несколько запросов, записи первыми, ничего не теряется")
    func chunks() {
        let record = { (index: Int) in
            StatementCommitBody.Record(externalId: "tbc:\(index)", type: .expense, amountMinor: 1, accountId: "a",
                                       categoryId: "c", occurredAt: "2026-11-21T08:02:00+05:00", merchant: nil, note: nil)
        }
        let move = { (index: Int) in
            StatementCommitBody.Move(externalIds: ["tbc:m\(index)"], fromAccountId: "a", toAccountId: "b", amountMinor: 1,
                                     occurredAt: "2026-11-21T08:02:00+05:00", note: nil)
        }
        let body = StatementCommitBody(records: (0..<3).map(record), moves: (0..<2).map(move))
        let parts = StatementCommitPlan.chunks(body, max: 2)
        #expect(parts.map(\.records.count) == [2, 1, 0])
        #expect(parts.map(\.moves.count) == [0, 1, 1])
        #expect(StatementCommitPlan.chunks(body).count == 1)
        #expect(StatementCommitPlan.chunks(StatementCommitBody()).isEmpty)
    }

    @Test("счёт карты запоминается по 4 цифрам и предлагается, пока счёт годится")
    func cardMemory() throws {
        let suite = "statement-cards-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let memory = StatementCardMemory(defaults: defaults)
        #expect(memory.account(for: "4821") == nil)
        memory.remember(["4821": "card"])
        memory.remember(["0937": "uzcard", "7710": "humo"])
        memory.remember(["4821": "card2"])

        // Another instance — after a restart — reads the same
        let again = StatementCardMemory(defaults: defaults)
        #expect(again.account(for: "4821") == "card2")
        #expect(again.account(for: "0937") == "uzcard")
        // Only the cards asked about, only an account that can still take a statement
        #expect(again.choices(for: ["4821", "0937", "1111"], usable: ["card2", "humo"]) == ["4821": "card2"])
        #expect(again.choices(for: [], usable: ["card2"]).isEmpty)
    }

    @Test("вопрос: варианты по причине, ответ собирается, только когда он полный")
    func questions() throws {
        let asks = try review().ask
        let transfer = StatementQuestion.ask(asks[0], answer: nil)
        #expect(transfer.options == [.record, .move, .skip])
        #expect(transfer.start.option == nil)
        #expect(!transfer.canClear)
        #expect(transfer.title(of: .skip).0 == "Не записывать")
        #expect(transfer.answer(.init(option: .skip)) == .skip)
        #expect(transfer.answer(.init(option: .record)) == nil)
        #expect(transfer.answer(.init(option: .record, categoryId: "c")) == .record(type: .expense, categoryId: "c", accountId: "card"))
        #expect(transfer.answer(.init(option: .move, otherAccountId: "card")) == nil)
        #expect(transfer.answer(.init(option: .move, otherAccountId: "cash")) == .move(otherAccountId: "cash"))

        let income = StatementQuestion.ask(asks[1], answer: .move(otherAccountId: "cash"))
        #expect(income.type == .income)
        #expect(income.start == .init(option: .move, otherAccountId: "cash"))
        #expect(income.title(of: .move).0 == "Перемещение со своего счёта")
        #expect(income.canClear)
        let skipped = StatementQuestion.ask(asks[0], answer: .skip)
        #expect(skipped.start == .init(option: .skip))
        #expect(skipped.canClear)

        let copy = StatementQuestion.ask(asks[3], answer: nil)
        #expect(copy.options == [.record, .skip])
        #expect(copy.answer(.init(option: .skip)) == .skip)
        #expect(copy.title(of: .skip).0 == "Повтор выписки TBC")

        let noAccount = StatementQuestion.ask(asks[4], answer: nil)
        #expect(noAccount.options == [.record, .skip])
        #expect(noAccount.asksAccount)
        #expect(noAccount.start.option == .record)
        #expect(noAccount.answer(.init(option: .record, categoryId: "c")) == nil)
        #expect(noAccount.answer(.init(option: .record, categoryId: "c", ownAccountId: "uzcard"))
            == .record(type: .expense, categoryId: "c", accountId: "uzcard"))

        let category = StatementQuestion.ask(asks[5], answer: nil)
        #expect(category.options == [.record, .skip])
        #expect(category.start.option == .record)
        #expect(!category.asksAccount)

        // #639: the server's hint of a question not answered is a guess — dashed; an answer is not
        let hinted = try StatementBodies.decode(StatementReview.self, data: StatementBodies.review(ask: [StatementBodies.askItem(
            StatementBodies.operation("tbc:20", kind: "card_transfer"), reason: "card_transfer",
            category: StatementBodies.category("other", "Другое", color: "mist", sure: false)
        )])).ask[0]
        #expect(StatementQuestion.ask(hinted, answer: nil).guess == "other")
        #expect(StatementQuestion.ask(hinted, answer: .record(type: .expense, categoryId: "other", accountId: "card")).guess == nil)
        #expect(transfer.guess == nil)
    }

    @Test("новая строка: другая категория или «Не записывать»; снять можно только данный ответ (#643)")
    func newQuestions() throws {
        let item = try review().new[0]
        let guessed = StatementQuestion.new(item, categoryId: nil, skipped: false)
        #expect(guessed.options == [.record, .skip])
        #expect(guessed.start == .init(option: .record, categoryId: "food"))
        #expect(!guessed.canClear)
        #expect(guessed.answer(.init(option: .skip)) == .skip)

        let chosen = StatementQuestion.new(item, categoryId: "cafe", skipped: false)
        #expect(chosen.start == .init(option: .record, categoryId: "cafe"))
        #expect(chosen.canClear)

        let skipped = StatementQuestion.new(item, categoryId: nil, skipped: true)
        #expect(skipped.start == .init(option: .skip, categoryId: "food"))
        #expect(skipped.canClear)

        // #639: a sure category is no guess; one the server is not sure of is dashed until chosen
        #expect(guessed.guess == nil)
        let unsure = try review().new[1]
        #expect(StatementQuestion.new(unsure, categoryId: nil, skipped: false).guess == "cafe")
        #expect(StatementQuestion.new(unsure, categoryId: "home", skipped: false).guess == nil)
    }

    @Test("«Не записывать» у новой строки и у вопроса: в тело не идут (#643)")
    func skippedRows() throws {
        var decisions = StatementDecisions()
        decisions.answers["tbc:1"] = .skip
        decisions.answers["tbc:4"] = .skip
        decisions.answers["tbc:5"] = .move(otherAccountId: "cash")
        let body = StatementCommitPlan.body(try review(), decisions)
        #expect(body.records.map(\.externalId) == ["tbc:2"])
        #expect(body.moves.map(\.externalIds) == [["tbc:3", "payme:aa:1"], ["tbc:5"]])
    }
}
