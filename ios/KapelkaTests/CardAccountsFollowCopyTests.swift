import Foundation
import Testing
@testable import Kapelka

/// A card's account follows the server at any reading of the accounts (#433), not only when the settings open: the copy
/// of «Записи», «Главная» and the card of «Записать» read the same accounts, and a rename reaches the next payment from
/// there — a new build rewrites the saved name before the settings are ever opened.
@MainActor
@Suite("Карты → счета: сверка по копии")
final class CardAccountsFollowCopyTests {
    private let suite = "kapelka-tests-cards-copy-\(UUID().uuidString)"

    deinit {
        UserDefaults.standard.removePersistentDomain(forName: suite)
    }

    /// The card chose «Карта» by its id; the server renamed it «Карта TBC» since.
    private func renamedCard(_ harness: OfflineHarness) async throws -> (OfflineCopy, CardAccountStore) {
        let cards = CardAccountStore(defaults: try #require(UserDefaults(suiteName: suite)))
        cards.noticed("TBC Uzbekistan")
        try cards.save(
            [CardAccount(card: "TBC Uzbekistan", account: "Карта", accountId: CopyFixtures.card, currency: .uzs)],
            removing: []
        )
        try await harness.seeded()
        await harness.server.putAccount(name: "Карта TBC")
        #expect(await harness.sync.sync(.pull) == .synced)
        var copy = harness.copy
        copy.cards = cards
        return (copy, cards)
    }

    @Test("после чтения во вкладке «Записи» оплата уходит с новым именем счёта, без настроек")
    func historyReconcilesTheCards() async throws {
        let harness = try OfflineHarness()
        let (copy, cards) = try await renamedCard(harness)
        #expect(cards.account(for: "TBC Uzbekistan") == "Карта")

        _ = await copy.history()

        #expect(cards.account(for: "TBC Uzbekistan") == "Карта TBC")
        #expect(cards.cards.first?.accountCurrency == "UZS")
    }

    @Test("главная и карточка «Записать» читают те же счета — и сверяют так же")
    func otherReadersReconcileToo() async throws {
        let harness = try OfflineHarness()
        let (copy, cards) = try await renamedCard(harness)

        _ = await copy.recordAccounts()
        #expect(cards.account(for: "TBC Uzbekistan") == "Карта TBC")

        // The harness keeps its files while it lives
        let other = try OfflineHarness()
        let (second, others) = try await renamedCard(other)
        let home = HomeModel(copy: second, memory: MemoryBalanceCheck(), now: { Date() })
        await home.reload()
        #expect(others.account(for: "TBC Uzbekistan") == "Карта TBC")
        withExtendedLifetime(other) {}
    }

    @Test("копии ещё нет — сохранённое не трогается")
    func noCopyLeavesTheCards() async throws {
        let harness = try OfflineHarness()
        let cards = CardAccountStore(defaults: try #require(UserDefaults(suiteName: suite)))
        cards.noticed("Humo")
        let saved = [CardAccount(card: "Humo", account: "Зарплатная", accountId: "acc-salary")]
        try cards.save(saved, removing: [])
        var copy = harness.copy
        copy.cards = cards

        _ = await copy.history()

        #expect(cards.cards == saved)
    }
}
