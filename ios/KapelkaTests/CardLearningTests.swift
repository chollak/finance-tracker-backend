import Foundation
import Testing
@testable import Kapelka

/// A card learns its account from the payment the user confirmed (#717).
@Suite("Карта запоминает счёт после подтверждения (#717)")
struct CardLearningTests {
    private func store() throws -> CardAccountStore {
        let suite = "card-learning-\(UUID().uuidString)"
        return CardAccountStore(defaults: try #require(UserDefaults(suiteName: suite)))
    }

    private func account(_ id: String, _ name: String, hidden: Bool = false) -> CopyAccount {
        CopyAccount(id: id, name: name, kind: "card", currency: "UZS", openingBalanceMinor: 0, openingDate: "2026-01-01",
                    openingAt: nil, isHidden: hidden, sortOrder: 0, seq: 1)
    }

    @Test("оплата карты без счёта запоминается; подтверждённый счёт связывает карту, следующие оплаты идут с ним")
    func learns() throws {
        let cards = try store()
        let payment = UUID()
        cards.noticed("TBC")
        cards.rememberPayment(payment, card: "TBC")
        #expect(cards.card(ofPayment: payment) == "TBC")
        #expect(cards.account(for: "TBC") == nil)

        #expect(cards.learn(card: "TBC", account: account("tbc", "TBC Card")))
        #expect(cards.account(for: "TBC") == "TBC Card")
        #expect(cards.cards.first?.accountId == "tbc")
        #expect(cards.cards.first?.isUnlinked == false)

        // Linked already: another confirmation does not move it; a linked card's payments are not kept
        #expect(!cards.learn(card: "TBC", account: account("cash", "Наличные")))
        #expect(cards.account(for: "TBC") == "TBC Card")
        let next = UUID()
        cards.rememberPayment(next, card: "TBC")
        #expect(cards.card(ofPayment: next) == nil)
    }

    @Test("скрытый счёт не связывает; память оплат ограничена")
    func limits() throws {
        let cards = try store()
        cards.noticed("Humo")
        #expect(!cards.learn(card: "Humo", account: account("old", "Старый", hidden: true)))
        let first = UUID()
        cards.rememberPayment(first, card: "Humo")
        for _ in 0..<CardAccountStore.paymentsLimit { cards.rememberPayment(UUID(), card: "Humo") }
        #expect(cards.card(ofPayment: first) == nil)
    }
}
