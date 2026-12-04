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
            synced: { _ = await copy.sync.sync() }
        )
    }

    /// The account's screen of the Mini App, where «Сверить остаток» lives: the app has no balance correction of its own.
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
