import Foundation
import Testing
@testable import Kapelka

/// «Магазин → категория» (roadmap №4): «Всегда «…» для «…»» of the record card, «Правила магазинов», the requests.
@MainActor
@Suite("Правила магазинов")
struct MerchantRulesTests {
    /// What the fake server was asked to put.
    final class Sent: @unchecked Sendable {
        var puts: [(String, String)] = []
        var deletes: [String] = []
    }

    private static func rules(_ sent: Sent, list: [MerchantRule] = [], deleteFails: Bool = false) -> MerchantRules {
        MerchantRules(
            list: { .success(list) },
            put: { merchant, categoryId in
                sent.puts.append((merchant, categoryId))
                return .success(MerchantRule(merchant: merchant, merchantKey: merchant.lowercased(), categoryId: categoryId))
            },
            delete: { key in
                sent.deletes.append(key)
                return deleteFails ? .later(.offline) : nil
            }
        )
    }

    @Test("карточка расхода с магазином предлагает правило на выбранную категорию; без магазина — нет")
    func card() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded([
            CopyFixtures.record("rec-shop", seq: 0, merchant: "KORZINKA 24"),
            CopyFixtures.record("rec-plain", seq: 0),
            CopyFixtures.record("rec-salary", seq: 0, type: .income, categoryId: CopyFixtures.salary, merchant: "ООО Работа"),
        ])
        defer { withExtendedLifetime(harness) {} }
        let list = harness.makeList()
        await list.reload()
        let sent = Sent()
        list.merchantRules = Self.rules(sent)

        list.openCard(for: "rec-shop")
        let card = try #require(list.card)
        #expect(card.ruleMerchant == "KORZINKA 24")
        #expect(!card.ruleMade)
        card.chooseCategory(CopyFixtures.cafe)
        await card.makeRule()
        #expect(sent.puts.first?.0 == "KORZINKA 24")
        #expect(sent.puts.first?.1 == CopyFixtures.cafe)
        #expect(card.ruleMade)
        // Another category chosen after: the rule says the old one
        card.chooseCategory(CopyFixtures.food)
        #expect(!card.ruleMade)

        list.openCard(for: "rec-plain")
        #expect(list.card?.ruleMerchant == nil)
        list.openCard(for: "rec-salary")
        #expect(list.card?.ruleMerchant == nil)
    }

    @Test("«Категория для всех»: все записи магазина в одну категорию, «?» снят, правило сохранено")
    func categoryForAll() async throws {
        let harness = try OfflineHarness()
        try await harness.seeded([
            CopyFixtures.record("k1", seq: 0, needsReview: true, merchant: "KORZINKA 24"),
            CopyFixtures.record("k2", seq: 0, categoryId: CopyFixtures.cafe, needsReview: true, merchant: "KORZINKA 7"),
        ])
        defer { withExtendedLifetime(harness) {} }
        let timer = ManualTimer()
        let list = harness.makeList(wait: timer.onMain)
        await list.reload()
        let sent = Sent()
        list.merchantRules = Self.rules(sent)

        await list.chooseCategoryForAll(CopyFixtures.cafe, ids: ["k1", "k2"], merchant: "KORZINKA")

        #expect(list.record(id: "k1")?.categoryId == CopyFixtures.cafe)
        #expect(list.record(id: "k1")?.needsReview == false)
        #expect(list.record(id: "k2")?.needsReview == false)
        #expect(sent.puts.first?.0 == "KORZINKA")
        #expect(list.notice?.message?.hasPrefix("«Кафе» — 2 записи") == true)
    }

    @Test("список правил: имя категории, скрытая — «категория скрыта»; удаление, не вышло — правило возвращается")
    func list() async {
        let sent = Sent()
        let rules = [
            MerchantRule(merchant: "KORZINKA", merchantKey: "korzinka", categoryId: CopyFixtures.food),
            MerchantRule(merchant: "EVOS", merchantKey: "evos", categoryId: "gone"),
        ]
        let food = CopyCategory(
            id: CopyFixtures.food, type: .expense, name: "Продукты", color: "peach", isHidden: false, isOther: false,
            sortOrder: 10, presetKey: nil, seq: 1, parentId: nil
        )
        let model = MerchantRulesModel(rules: Self.rules(sent, list: rules, deleteFails: true), categories: { [food] })
        await model.load()
        #expect(model.rows.map(\.category?.name) == ["Продукты", nil])

        await model.delete("evos")
        #expect(sent.deletes == ["evos"])
        #expect(model.rows.map(\.id) == ["korzinka", "evos"])
        #expect(model.problem != nil)
    }
}

@Suite("Клиент записей: правила магазинов")
struct MerchantRulesClientTests {
    private let base = "https://kapelka-pc.example-tailnet.ts.net"

    @Test("PUT /api/merchant-rules с магазином и категорией; DELETE по ключу")
    func requests() async throws {
        let transport = FakeTransport([
            .http(200, body: #"{"success":true,"data":{"merchant":"KORZINKA 24","merchantKey":"korzinka","categoryId":"c1","updatedAt":"2026-12-07T09:00:00.000Z"}}"#),
            .http(200, body: #"{"success":true,"data":{"merchantKey":"korzinka"}}"#),
        ])
        let settings = TestSettings()
        let client = RecordsClient(configuration: { settings.recordsAccess }, transport: transport)

        let rule = try await client.putMerchantRule(merchant: "KORZINKA 24", categoryId: "c1")
        #expect(rule.merchantKey == "korzinka")
        try await client.deleteMerchantRule("korzinka")

        let requests = await transport.requests
        #expect(requests.map(\.httpMethod) == ["PUT", "DELETE"])
        #expect(requests.first?.url?.absoluteString == "\(base)/api/merchant-rules")
        #expect(requests.last?.url?.absoluteString == "\(base)/api/merchant-rules/korzinka")
        let body = try #require(requests.first?.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: String] })
        #expect(body == ["merchant": "KORZINKA 24", "categoryId": "c1"])
    }
}
