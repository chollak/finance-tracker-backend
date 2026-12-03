import Foundation

/// The server's accounts for «Карты → счета» of the settings (#415), hidden ones too. Reading them, the saved cards
/// follow the server (`CardAccountStore.reconcile`), as they do at each reading of the copy's accounts (#433,
/// `OfflineCopy.accounts()`): a rename reaches the next payment, a name typed in a build before #415 gets its id, a
/// hidden account's name stops going out — at once, not at «Сохранить», which «Отмена» would skip. An answer that did
/// not come changes nothing.
struct CardAccountsSource: Sendable {
    let cards: CardAccountStore
    let now: @Sendable () -> Date
    let accounts: @Sendable () async throws(RecordsFailure) -> [RecordAccount]

    init(
        cards: CardAccountStore,
        now: @escaping @Sendable () -> Date = { Date() },
        accounts: @escaping @Sendable () async throws(RecordsFailure) -> [RecordAccount]
    ) {
        self.cards = cards
        self.now = now
        self.accounts = accounts
    }

    func read() async -> Result<[RecordAccount], RecordsFailure> {
        do throws(RecordsFailure) {
            let accounts = try await accounts()
            cards.reconcile(with: accounts, readAt: now())
            return .success(accounts)
        } catch {
            return .failure(error)
        }
    }
}
