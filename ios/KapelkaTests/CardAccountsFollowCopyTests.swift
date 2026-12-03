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

    /// The review of #545: the settings read «Карта TBC» from the server after the copy's last synchronisation; the
    /// copy still says «Карта». Reading it must not take the card back to the old name — that name may be another
    /// account's by now, and the payment would go there without a word.
    @Test("копия старше прочтения сервера в настройках не откатывает имя счёта карты")
    func olderCopyDoesNotRollBackTheCard() async throws {
        let harness = try OfflineHarness()
        let cards = CardAccountStore(defaults: try #require(UserDefaults(suiteName: suite)))
        cards.noticed("TBC Uzbekistan")
        try cards.save(
            [CardAccount(card: "TBC Uzbekistan", account: "Карта", accountId: CopyFixtures.card)],
            removing: []
        )
        try await harness.seeded()
        var copy = harness.copy
        copy.cards = cards
        let clock = harness.queues.clock
        clock.advance(by: 60)
        let renamed = [RecordAccount(id: CopyFixtures.card, name: "Карта TBC", currency: "UZS")]
        let settings = CardAccountsSource(cards: cards, now: { clock.now }) { () async throws(RecordsFailure) in renamed }
        _ = await settings.read()
        #expect(cards.account(for: "TBC Uzbekistan") == "Карта TBC")

        _ = await copy.history()
        _ = await copy.recordAccounts()

        #expect(cards.account(for: "TBC Uzbekistan") == "Карта TBC")

        // The next synchronisation brings a newer name: the copy is the fresher one now, and the card follows it
        clock.advance(by: 60)
        await harness.server.putAccount(name: "Карта TBC 2")
        #expect(await harness.sync.sync(.pull) == .synced)
        _ = await copy.history()
        #expect(cards.account(for: "TBC Uzbekistan") == "Карта TBC 2")
    }

    /// A copy without a whole synchronisation — none yet, a first load cut short after its first page, erased by
    /// «Выйти» — has no time to compare with: its accounts may be any age, so the cards stay as saved.
    @Test("копия без целой синхронизации — сохранённое не трогается, даже если счёт в ней есть")
    func copyWithoutSyncLeavesTheCards() throws {
        let cards = CardAccountStore(defaults: try #require(UserDefaults(suiteName: suite)))
        cards.noticed("Humo")
        let saved = [CardAccount(card: "Humo", account: "Зарплатная", accountId: "acc-salary")]
        try cards.save(saved, removing: [])

        cards.reconcile(withCopy: [RecordAccount(id: "acc-salary", name: "Зарплата")], syncedAt: nil)

        #expect(cards.cards == saved)
    }
}
