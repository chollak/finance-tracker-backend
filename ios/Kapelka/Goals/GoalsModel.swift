import Foundation

/// The server's goals, for the model: each call says what went wrong, `nil` — it went.
struct GoalsService: Sendable {
    let list: @Sendable () async -> Result<[SavingsGoal], RecordsFailure>
    let add: @Sendable (SavingsGoalFields) async -> Result<SavingsGoal, RecordsFailure>
    let change: @Sendable (String, SavingsGoalFields) async -> Result<SavingsGoal, RecordsFailure>
    let delete: @Sendable (String) async -> RecordsFailure?

    static func live(_ client: RecordsClient) -> GoalsService {
        GoalsService(
            list: { do throws(RecordsFailure) { return .success(try await client.savingsGoals()) } catch { return .failure(error) } },
            add: { fields in
                do throws(RecordsFailure) { return .success(try await client.addSavingsGoal(fields)) } catch { return .failure(error) }
            },
            change: { id, fields in
                do throws(RecordsFailure) { return .success(try await client.changeSavingsGoal(id, fields)) } catch { return .failure(error) }
            },
            delete: { id in
                do throws(RecordsFailure) {
                    try await client.deleteSavingsGoal(id)
                    return nil
                } catch {
                    return error
                }
            }
        )
    }
}

/// «Цели» (roadmap №10) on Home and on their screen: the server's goals with the copy's balances.
@MainActor
@Observable
final class GoalsModel {
    private(set) var goals: [SavingsGoal] = []
    /// The accounts as Home counts them: a goal on an account shows its balance; the form chooses from the visible.
    private(set) var accounts: [AccountRow] = []
    private(set) var loaded = false
    var problem: String?

    private let service: GoalsService
    private let readAccounts: @MainActor () async -> [AccountRow]
    private let today: @Sendable () -> String

    init(
        service: GoalsService, accounts: @escaping @MainActor () async -> [AccountRow],
        today: @escaping @Sendable () -> String = GoalsModel.tashkentToday
    ) {
        self.service = service
        readAccounts = accounts
        self.today = today
    }

    var lines: [GoalLine] {
        let balances = Dictionary(accounts.compactMap { row in row.balanceMinor.map { (row.id, $0) } }) { first, _ in first }
        let names = Dictionary(accounts.map { ($0.id, $0.name) }) { first, _ in first }
        let day = today()
        return goals.map { GoalLine.make($0, balances: balances, accountNames: names, today: day) }
    }

    func goal(_ id: String) -> SavingsGoal? { goals.first { $0.id == id } }

    func load() async {
        accounts = await readAccounts()
        switch await service.list() {
        case let .success(list):
            goals = list.sorted { $0.sortOrder < $1.sortOrder }
            problem = nil
        case let .failure(failure):
            // Without a connection the last list stays
            if !loaded || goals.isEmpty { problem = "Цели не загрузились: \(failure.reason)" }
        }
        loaded = true
    }

    @discardableResult
    func add(_ fields: SavingsGoalFields) async -> Bool {
        problem = nil
        switch await service.add(fields) {
        case let .success(goal):
            goals.append(goal)
            return true
        case let .failure(failure):
            problem = Self.problem(failure)
            return false
        }
    }

    @discardableResult
    func change(_ id: String, _ fields: SavingsGoalFields) async -> Bool {
        guard !fields.isEmpty else { return true }
        problem = nil
        switch await service.change(id, fields) {
        case let .success(goal):
            if let index = goals.firstIndex(where: { $0.id == id }) { goals[index] = goal }
            return true
        case let .failure(failure):
            problem = Self.problem(failure)
            return false
        }
    }

    /// Gone at once; back if the server did not take it.
    func delete(_ id: String) async {
        guard let index = goals.firstIndex(where: { $0.id == id }) else { return }
        let goal = goals.remove(at: index)
        if let failure = await service.delete(id) {
            goals.insert(goal, at: min(index, goals.count))
            problem = "Не удалил: \(failure.reason)"
        }
    }

    static func problem(_ failure: RecordsFailure) -> String {
        failure == .refused ? "Сервер не принял: проверьте название и сумму" : "Не сохранил: \(failure.reason)"
    }

    nonisolated static func tashkentToday() -> String {
        let parts = HomeSummary.tashkent.dateComponents([.year, .month, .day], from: Date())
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}
