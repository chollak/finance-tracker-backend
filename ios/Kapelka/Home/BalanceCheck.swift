import Foundation
import os

/// The server's numbers on the last page of a synchronisation (`checks` of `GET /api/sync`): its balances, the total
/// and the month, from the same snapshot as the copy.
struct SyncChecks: Codable, Equatable, Sendable {
    struct AccountCheck: Codable, Equatable, Sendable {
        let id: String
        let balanceMinor: Int
    }

    struct MonthCheck: Codable, Equatable, Sendable {
        let from: String
        let to: String
        let incomeMinor: Int
        let expenseMinor: Int
        let needsReviewCount: Int

        var range: MonthRange { MonthRange(from: from, to: to) }
    }

    let cursor: Int
    let accounts: [AccountCheck]
    let totalMinor: Int
    let month: MonthCheck

    /// As the copy keeps them (`LocalStore.checks`); `nil` for anything else.
    init?(_ value: JSONValue?) {
        guard let value, value != .null,
              let data = try? JSONEncoder().encode(value),
              let checks = try? JSONDecoder().decode(SyncChecks.self, from: data) else { return nil }
        self = checks
    }
}

/// One number the phone counted otherwise than the server.
struct CheckDifference: Equatable, Sendable {
    /// «счёт acc-1», «итог», «доход месяца»…
    let what: String
    let phone: Int
    let server: Int
    /// Money in this currency; `nil` — a count of records.
    var currency: String? = "UZS"

    /// «счёт acc-1: на телефоне 25 000 сум, на сервере 20 000 сум, разница 5 000 сум» — for the journal on the phone;
    /// the difference is how far the phone is off.
    var text: String {
        let shown = { (number: Int) in currency.map { MoneyText.format(minor: number, currency: $0) } ?? "\(number)" }
        return "\(what): на телефоне \(shown(phone)), на сервере \(shown(server)), разница \(shown(phone - server))"
    }
}

extension MoneyBook {
    /// What differs from `checks`, the month being `checks.month` — not the phone's clock (раздел 5). The copy given is
    /// the clean one, without the waiting operations: the server has not seen them.
    func differences(from checks: SyncChecks) -> [CheckDifference] {
        let summary = balances()
        let phone = Dictionary(summary.accounts.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var differences: [CheckDifference] = []
        for check in checks.accounts {
            let counted = phone[check.id]
            if counted?.balanceMinor != check.balanceMinor {
                differences.append(CheckDifference(
                    what: "счёт \(check.id)", phone: counted?.balanceMinor ?? 0, server: check.balanceMinor,
                    currency: counted?.account.currency ?? "UZS"
                ))
            }
        }
        if summary.totalMinor != checks.totalMinor {
            differences.append(CheckDifference(what: "итог", phone: summary.totalMinor, server: checks.totalMinor))
        }
        let month = self.month(checks.month.range)
        let server = checks.month
        if month.incomeMinor != server.incomeMinor {
            differences.append(CheckDifference(what: "доход месяца", phone: month.incomeMinor, server: server.incomeMinor))
        }
        if month.expenseMinor != server.expenseMinor {
            differences.append(CheckDifference(what: "расход месяца", phone: month.expenseMinor, server: server.expenseMinor))
        }
        if month.needsReviewCount != server.needsReviewCount {
            differences.append(CheckDifference(
                what: "записей на проверке", phone: month.needsReviewCount, server: server.needsReviewCount, currency: nil
            ))
        }
        return differences
    }

    /// The copy as the server sent it: no waiting operations laid over.
    init(clean copy: SyncedCopy) {
        self.init(
            accounts: copy.accounts,
            records: copy.records,
            moves: copy.moves,
            usdRateMinor: UsdRate.effectiveMinor(copy.usdRate)
        )
    }
}

/// The rate in effect from the copy's `usdRate` (`GET /api/rates/usd`): `effective.rateMinor`, the user's own or the
/// Central Bank's.
enum UsdRate {
    static func effectiveMinor(_ value: JSONValue?) -> Int? {
        guard case let .object(rate)? = value, case let .object(effective)? = rate["effective"],
              case let .number(minor)? = effective["rateMinor"], minor > 0 else { return nil }
        return Int(minor)
    }
}

/// What the check after a synchronisation found.
enum BalanceCheckOutcome: Equatable, Sendable {
    /// The last page brought no checks, or the copy has no owner to tie the server's numbers to: nothing to check.
    case noChecks
    case matched
    /// It did not match, a full load came and then it did.
    case reloaded
    /// It did not match after a full load: the screens show the server's numbers until it does.
    case serverNumbers
    /// It did not match and the full load did not come: the phone's own numbers, another try with the next sync.
    case different
    /// The copy changed after the last page — a phrase's records, an edit's answer, a deletion — so the page's checks
    /// do not count that row yet: no check until the next synchronisation brings it (#500).
    case copyChanged
}

/// The server's numbers the screens show instead of their own: the `cursor` of their checks and the account whose copy
/// the check counted (#528). A check still running at «Выйти» may write them after the copy went; tied to the account,
/// they never count for the copy of another.
struct ServerNumbers: Codable, Equatable, Sendable {
    let owner: String
    let cursor: Int
}

/// What the check keeps between launches: when it last loaded the copy anew, and the checks whose numbers the screens
/// show instead of their own.
protocol BalanceCheckMemory: Sendable {
    func lastReload() -> Date?
    func setLastReload(_ moment: Date)
    /// `nil` — the phone's own numbers.
    func serverNumbers() -> ServerNumbers?
    func setServerNumbers(_ numbers: ServerNumbers?)
}

extension BalanceCheckMemory {
    /// The `cursor` of the checks whose numbers the copy of `owner` shows; `nil` — its own numbers, and always for a copy
    /// without an owner.
    func serverCursor(of owner: String?) -> Int? {
        guard let owner, let numbers = serverNumbers(), numbers.owner == owner else { return nil }
        return numbers.cursor
    }
}

/// `UserDefaults` of the app: a moment, a number and the account's id, no money.
struct DefaultsBalanceCheckMemory: BalanceCheckMemory, @unchecked Sendable {
    // UserDefaults is thread-safe; each value is one key, written whole
    private static let reloadKey = "balanceCheck.lastReload"
    private static let numbersKey = "balanceCheck.serverNumbers"
    /// The cursor alone, as kept before #528: of no known account, so never read and erased on creation (#537).
    private static let cursorWithoutAccountKey = "balanceCheck.serverCursor"

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        // Erased here, not on a write: the check writes only when the shown numbers change, so it may never write
        defaults.removeObject(forKey: Self.cursorWithoutAccountKey)
    }

    func lastReload() -> Date? {
        defaults.object(forKey: Self.reloadKey) as? Date
    }

    func setLastReload(_ moment: Date) {
        defaults.set(moment, forKey: Self.reloadKey)
    }

    func serverNumbers() -> ServerNumbers? {
        guard let data = defaults.data(forKey: Self.numbersKey) else { return nil }
        return try? JSONDecoder().decode(ServerNumbers.self, from: data)
    }

    func setServerNumbers(_ numbers: ServerNumbers?) {
        guard let numbers, let data = try? JSONEncoder().encode(numbers) else {
            defaults.removeObject(forKey: Self.numbersKey)
            return
        }
        defaults.set(data, forKey: Self.numbersKey)
    }
}

/// The check of the copy against `checks` after each synchronisation (#482, раздел 5): matched — nothing; not — one full
/// load; not after it — the screens show the server's numbers and the journal (#241) keeps «Остаток не сошёлся» with
/// what differs. That is a fault of the formula, fixed by the journal: a load for it comes at most once a day, so it
/// never turns into loading the whole history on every synchronisation. One check at a time. A copy that changed past
/// its last page is not checked: the next synchronisation brings that row and checks that count it (#500).
actor BalanceReconciler {
    static let reloadInterval: TimeInterval = 24 * 3600
    static let failureText = "Остаток не сошёлся — на экране числа сервера"

    private static let logger = Logger(subsystem: "kapelka", category: "balance-check")

    private let store: LocalStore
    private let resync: @Sendable () async -> SyncResult
    private let journal: CommandJournal
    private let memory: any BalanceCheckMemory
    private let now: @Sendable () -> Date
    private var running = false

    init(
        store: LocalStore,
        resync: @escaping @Sendable () async -> SyncResult,
        journal: CommandJournal,
        memory: any BalanceCheckMemory,
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.store = store
        self.resync = resync
        self.journal = journal
        self.memory = memory
        self.now = now
    }

    /// After a synchronisation that brought the copy up to the server. A call while one runs is that one's: `.matched`.
    @discardableResult
    func check() async -> BalanceCheckOutcome {
        guard !running else { return .matched }
        running = true
        defer { running = false }
        let (numbers, differences): (ServerNumbers, [CheckDifference])
        switch await compare() {
        case let .compared(found, different): (numbers, differences) = (found, different)
        case let .skipped(outcome): return outcome
        }
        guard !differences.isEmpty else {
            await show(nil)
            return .matched
        }
        if let last = memory.lastReload(), now().timeIntervalSince(last) < Self.reloadInterval {
            await show(numbers)
            return .serverNumbers
        }
        Self.logger.notice("Balance check: \(differences.count, privacy: .public) differences, loading the copy anew")
        guard await resync() == .synced else { return .different }
        memory.setLastReload(now())
        return await afterReload()
    }

    private func afterReload() async -> BalanceCheckOutcome {
        switch await compare() {
        case let .skipped(outcome):
            return outcome
        case let .compared(_, still) where still.isEmpty:
            await show(nil)
            return .reloaded
        case let .compared(reloaded, still):
            await show(reloaded)
            await write(still)
            return .serverNumbers
        }
    }

    /// The screens show these server numbers, or their own (`nil`). Home reads again at once: the copy did not change,
    /// so nothing else would wake it (#500).
    private func show(_ numbers: ServerNumbers?) async {
        guard memory.serverNumbers() != numbers else { return }
        memory.setServerNumbers(numbers)
        await store.numbersChanged()
    }

    private enum Comparison {
        /// The numbers to show should the copy differ — of the checks and the copy's account, read with them — and
        /// what differs.
        case compared(ServerNumbers, [CheckDifference])
        /// Nothing to compare: no checks, a copy without an owner, a copy changed past its last page, or one not readable.
        case skipped(BalanceCheckOutcome)
    }

    private func compare() async -> Comparison {
        do {
            // One read of the store: a phrase's records written between the checks and the rows would be a difference
            guard let copy = try await store.asSynced() else { return .skipped(.copyChanged) }
            guard let checks = SyncChecks(copy.checks) else { return .skipped(.noChecks) }
            // A synchronisation always writes the owner with the page (`LocalStore.apply`), so such a copy does not
            // come; should it, the server's numbers would have no account to belong to (#528): no check, as without
            // checks — neither a load nor the journal, and the screens keep their own numbers (#537)
            guard let owner = copy.owner else { return .skipped(.noChecks) }
            let numbers = ServerNumbers(owner: owner, cursor: checks.cursor)
            return .compared(numbers, MoneyBook(clean: copy).differences(from: checks))
        } catch {
            Self.logger.error("Balance check: the copy is not readable: \(String(describing: error), privacy: .public)")
            return .skipped(.noChecks)
        }
    }

    private func write(_ differences: [CheckDifference]) async {
        let run = await journal.begin(.balanceCheck)
        for difference in differences {
            await journal.step(run, difference.text)
        }
        await journal.fail(run, Self.failureText)
    }
}
