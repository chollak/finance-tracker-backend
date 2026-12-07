import Foundation

typealias AccountAdder = @MainActor (NewAccount) async -> Result<RecordAccount, RecordsFailure>
typealias AccountChanger = @MainActor (String, AccountChange) async -> Result<RecordAccount, RecordsFailure>

/// «Настройки → Счета» (roadmap №6): the accounts in the copy's order with their balances, hidden ones last; what was
/// changed here stays as changed until the copy says the same.
@MainActor
@Observable
final class AccountsModel {
    private(set) var all: [AccountRow] = []
    private(set) var loaded = false
    /// The last change the server did not take.
    var problem: String?

    private let read: @MainActor () async -> [AccountRow]
    let add: AccountAdder
    let change: AccountChanger
    /// Changed or added here; the copy has not brought it yet.
    private var mine: [String: AccountRow] = [:]

    init(read: @escaping @MainActor () async -> [AccountRow], add: @escaping AccountAdder, change: @escaping AccountChanger) {
        self.read = read
        self.add = add
        self.change = change
    }

    func load() async {
        let copy = await read()
        mine = mine.filter { id, row in
            guard let stored = copy.first(where: { $0.id == id }) else { return true }
            return stored.name != row.name || stored.isHidden != row.isHidden
        }
        let kept = copy.map { stored -> AccountRow in
            guard let changed = mine[stored.id] else { return stored }
            var row = stored
            row.name = changed.name
            row.isHidden = changed.isHidden
            return row
        }
        let added = mine.values.filter { new in !copy.contains { $0.id == new.id } }.sorted { $0.sortOrder < $1.sortOrder }
        all = kept + added
        loaded = true
    }

    /// Visible first, in the copy's order; hidden after.
    var rows: [AccountRow] {
        all.filter { !$0.isHidden } + all.filter(\.isHidden)
    }

    func account(_ id: String) -> AccountRow? { all.first { $0.id == id } }

    /// The last visible account stays: the server refuses to hide it, and records need one.
    func canHide(_ id: String) -> Bool {
        all.contains { $0.id != id && !$0.isHidden }
    }

    /// Sends one change; the list shows it at once when the server took it.
    @discardableResult
    func apply(_ id: String, _ update: AccountChange) async -> Bool {
        guard !update.isEmpty else { return true }
        problem = nil
        switch await change(id, update) {
        case let .success(changed):
            guard var row = account(id) else { return true }
            row.name = changed.name
            row.isHidden = changed.isHidden
            took(row)
            return true
        case let .failure(failure):
            problem = Self.problem(failure)
            return false
        }
    }

    /// «Новый счёт»: the list has it at once, its balance as typed.
    @discardableResult
    func create(_ account: NewAccount) async -> Bool {
        problem = nil
        switch await add(account) {
        case let .success(added):
            took(AccountRow(
                id: added.id, name: added.name, kind: account.kind, currency: added.currency ?? account.currency,
                isHidden: added.isHidden, sortOrder: (all.map(\.sortOrder).max() ?? 0) + 10,
                balanceMinor: account.openingBalanceMinor
            ))
            return true
        case let .failure(failure):
            problem = Self.problem(failure)
            return false
        }
    }

    private func took(_ row: AccountRow) {
        mine[row.id] = row
        if let index = all.firstIndex(where: { $0.id == row.id }) {
            all[index] = row
        } else {
            all.append(row)
        }
    }

    static func problem(_ failure: RecordsFailure) -> String {
        failure == .refused ? "Сервер не принял: счёт с таким именем уже есть или так нельзя" : "Не сохранил: \(failure.reason)"
    }
}
