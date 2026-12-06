import Foundation

/// «Категории» of the settings (#714): the user's categories of one type in the order of a choice — subcategories under
/// their parent, hidden ones too — and the changes made here, kept until the copy has them.
@MainActor
@Observable
final class CategoriesModel {
    var type: Record.Kind = .expense
    private(set) var all: [CopyCategory] = []
    private(set) var loaded = false
    /// The last change the server did not take.
    var problem: String?

    private let read: @MainActor () async -> [CopyCategory]
    let change: CategoryChanger
    let add: CategoryAdder

    init(read: @escaping @MainActor () async -> [CopyCategory], change: @escaping CategoryChanger,
         add: @escaping CategoryAdder) {
        self.read = read
        self.change = change
        self.add = add
    }

    func load() async {
        let copy = await read()
        // What was changed here stays as changed until the copy says the same
        let mine = Dictionary(all.map { ($0.id, $0) }) { first, _ in first }
        all = copy.map { stored in mine[stored.id].map { $0.seq == 0 ? $0 : stored } ?? stored }
            + all.filter { new in new.seq == 0 && !copy.contains { $0.id == new.id } }
        loaded = true
    }

    /// The rows of the type: the user's order, each subcategory under its parent.
    var rows: [CategoryTree.Row] {
        CategoryTree.rows(all.filter { $0.type == type }.sorted { $0.sortOrder < $1.sortOrder })
    }

    func category(_ id: String) -> CopyCategory? { all.first { $0.id == id } }

    /// It has subcategories: it cannot go inside another.
    func hasChildren(_ id: String) -> Bool { all.contains { $0.parentId == id } }

    /// The categories `id` may go inside: visible top-level ones of its type, not itself.
    func parents(for id: String) -> [CopyCategory] {
        guard let category = category(id) else { return [] }
        return CategoryTree.parents(all, type: category.type).filter { $0.id != id }
    }

    func took(_ category: CopyCategory) {
        if let index = all.firstIndex(where: { $0.id == category.id }) {
            all[index] = category
        } else {
            all.append(category)
        }
    }

    /// Sends one change; the list shows it at once when the server took it.
    @discardableResult
    func apply(_ id: String, _ update: CategoryChange) async -> Bool {
        guard !update.isEmpty else { return true }
        problem = nil
        switch await change(id, update) {
        case let .success(changed):
            took(CopyCategory(
                id: changed.id, type: changed.type, name: changed.name, color: changed.color, isHidden: changed.isHidden,
                isOther: changed.isOther, sortOrder: changed.sortOrder, presetKey: changed.presetKey, seq: 0,
                parentId: changed.parentId
            ))
            return true
        case let .failure(failure):
            problem = failure == .refused ? "Сервер не принял: такое имя уже есть или так нельзя" : "Не сохранил: \(failure.reason)"
            return false
        }
    }
}
