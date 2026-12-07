import Foundation

/// «Правила магазинов» of the settings (roadmap №4): the rules with their categories' names; a swipe deletes one.
@MainActor
@Observable
final class MerchantRulesModel {
    struct Row: Equatable, Identifiable {
        let rule: MerchantRule
        /// `nil` — the category is gone or hidden: the rule does nothing until it is shown again.
        let category: CopyCategory?

        var id: String { rule.id }
    }

    private(set) var rows: [Row] = []
    private(set) var loaded = false
    var problem: String?

    private let rules: MerchantRules
    private let categories: @MainActor () async -> [CopyCategory]

    init(rules: MerchantRules, categories: @escaping @MainActor () async -> [CopyCategory]) {
        self.rules = rules
        self.categories = categories
    }

    func load() async {
        let all = await categories()
        switch await rules.list() {
        case let .success(list):
            problem = nil
            rows = list.map { rule in
                Row(rule: rule, category: all.first { $0.id == rule.categoryId && !$0.isHidden })
            }
        case let .failure(failure):
            problem = "Не загрузил правила: \(failure.reason)"
        }
        loaded = true
    }

    /// Gone from the list at once; back if the server did not take it.
    func delete(_ key: String) async {
        guard let index = rows.firstIndex(where: { $0.id == key }) else { return }
        let row = rows.remove(at: index)
        if let failure = await rules.delete(key) {
            rows.insert(row, at: min(index, rows.count))
            problem = "Не удалил: \(failure.reason)"
        }
    }
}
