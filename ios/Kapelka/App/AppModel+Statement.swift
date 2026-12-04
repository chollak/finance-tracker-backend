import Foundation

/// «Сверка по выписке» (#628): the flow over the services, a new one each time it opens.
extension AppModel {
    func makeStatementFlow() -> StatementFlow? {
        guard let client = services.statements else { return nil }
        let copy = services.copy
        return StatementFlow(
            client: client,
            memory: services.statementCards,
            loadBook: { await Self.statementBook(copy) },
            // What was written comes to the copy, and so to Home and «Записи», by the usual synchronisation (#480)
            synced: { _ = await copy.sync.sync() },
            receipts: Self.receiptQueue(queue: services.queue, cards: services.cards),
            balance: balanceAdjuster()
        )
    }

    /// «Сверить остаток» (#640): the queue goes first, the copy comes up after; `nil` without the client.
    func balanceAdjuster() -> BalanceAdjuster? {
        guard let client = services.balance else { return nil }
        let queue = services.queue
        let copy = services.copy
        return BalanceAdjuster.live(
            client: client,
            waiting: { BalanceAdjuster.waiting(await queue.state()) },
            send: { await queue.flush() },
            sync: { _ = await copy.sync.sync() }
        )
    }

    /// The Apple Pay payments of the queue a receipt's purchase may be (#629), and the amount put into one Wallet gave
    /// without it — then the queue goes, as after any new payment.
    nonisolated static func receiptQueue(queue: CaptureQueue, cards: CardAccountStore) -> ReceiptQueue {
        ReceiptQueue(
            match: { operation, accountId in
                let captures = await queue.state().captures
                let walletCards = cards.cards
                return ReceiptPayments.match(operation, accountId: accountId, in: captures) { card in
                    walletCards.first { $0.card == card && !$0.isAccountHidden }?.accountId
                }
            },
            fill: { clientId, amountMinor in
                guard (try? await queue.fillAmount(clientId, amountMinor: amountMinor)) != nil else { return false }
                Task { await queue.flush() }
                return true
            }
        )
    }

    /// The account's screen of the Mini App: «Сверить» of «Готово» opens it only when the app has no balance client of
    /// its own (#640) — never in the app as built.
    func statementAccountPage(_ accountId: String) -> URL? {
        services.settings.address?.appending(path: "accounts").appending(path: accountId)
    }

    /// Accounts with the balances the phone counts (#482) and the categories, from the copy; empty before it loads.
    nonisolated private static func statementBook(_ copy: OfflineCopy) async -> StatementBook {
        do {
            let accounts = try await copy.accounts()
            let records = try await copy.records()
            let moves = try await copy.store.moves()
            let categories = try await copy.store.categories()
            let book = MoneyBook(accounts: accounts, records: records, moves: moves, usdRateMinor: nil)
            return StatementBook(accounts: book.balances().accounts, categories: categories)
        } catch {
            return StatementBook()
        }
    }
}
