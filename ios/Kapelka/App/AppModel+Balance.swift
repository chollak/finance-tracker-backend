import Foundation

/// «Сверить остаток» (#640, #670) over the services: from «Готово» of a statement and from the balance card of Home.
extension AppModel {
    /// The queue goes first, the copy comes up after; the sheet weighs the typed balance against the one Home shows;
    /// `nil` without the client.
    func balanceAdjuster() -> BalanceAdjuster? {
        guard let client = services.balance else { return nil }
        let queue = services.queue
        let copy = services.copy
        let memory = services.balanceCheck
        return BalanceAdjuster.live(
            client: client,
            waiting: { BalanceQueueMark.of(await queue.state()) },
            send: { await queue.flush() },
            sync: { _ = await copy.sync.sync() },
            balance: { await Self.countedBalance(of: $0, copy: copy, memory: memory) },
            writtenToday: { await Self.adjustmentToday(of: $0, copy: copy) }
        )
    }

    /// The account's balance as Home counts it now (`HomeSummary.balances`); `nil` before the copy, or not in it.
    nonisolated static func countedBalance(
        of accountId: String, copy: OfflineCopy, memory: any BalanceCheckMemory
    ) async -> Int? {
        do {
            let store = copy.store
            let meta = try await store.meta()
            guard meta.hasCopy else { return nil }
            var input = HomeInput()
            input.accounts = try await copy.accounts()
            input.records = try await copy.records()
            input.moves = try await store.moves()
            input.usdRate = try await store.usdRate()
            input.checks = SyncChecks(try await store.checks())
            input.serverCursor = memory.serverCursor(of: meta.owner)
            let ready = input
            let summary = await OffMain.run(nil) { HomeSummary.balances(ready) }
            return summary.accounts.first { $0.id == accountId }?.balanceMinor
        } catch {
            return nil
        }
    }

    /// The account's adjustment written today on Tashkent's clock, from the copy just brought up.
    nonisolated static func adjustmentToday(of accountId: String, copy: OfflineCopy) async -> CopyMove? {
        guard let moves = try? await copy.store.moves() else { return nil }
        let today = RecordsIndex.day(of: Date(), calendar: HomeSummary.tashkent)
        return BalanceAdjuster.writtenToday(moves, accountId: accountId, today: today)
    }
}
