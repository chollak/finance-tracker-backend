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
            sync: { await Self.syncAfterAdjustment(copy.sync) },
            balance: { await Self.countedBalance(of: $0, copy: copy, memory: memory) },
            writtenRecently: { await Self.adjustmentJustWritten(of: $0, now: $1, copy: copy) }
        )
    }

    /// The copy brought up after an adjustment or its «Вернуть»: as «потянуть вниз», not the automatic one, which skips
    /// a run within `CopySync.minimumInterval` of the last — a repeat after a lost answer comes right after the
    /// synchronisation the connection's return started, and would look for its adjustment in the old copy.
    @discardableResult
    nonisolated static func syncAfterAdjustment(_ sync: CopySync) async -> SyncResult {
        await sync.sync(.pull)
    }

    /// The account's balance as Home counts it now (`HomeSummary.balances`); `nil` before the copy, or not in it.
    nonisolated static func countedBalance(
        of accountId: String, copy: OfflineCopy, memory: any BalanceCheckMemory
    ) async -> Int? {
        await countedBalances(copy: copy, memory: memory)?.accounts.first { $0.id == accountId }?.balanceMinor
    }

    /// Every account's balance as Home counts it now, hidden ones too; `nil` before the copy.
    nonisolated static func countedBalances(copy: OfflineCopy, memory: any BalanceCheckMemory) async -> AccountsSummary? {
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
            return await OffMain.run(nil) { HomeSummary.balances(ready) }
        } catch {
            return nil
        }
    }

    /// The account's adjustment written moments before `now` — the server's clock (#686), from the copy just brought up.
    nonisolated static func adjustmentJustWritten(of accountId: String, now: Date, copy: OfflineCopy) async -> CopyMove? {
        guard let moves = try? await copy.store.moves() else { return nil }
        return BalanceAdjuster.writtenRecently(moves, accountId: accountId, now: now)
    }
}
