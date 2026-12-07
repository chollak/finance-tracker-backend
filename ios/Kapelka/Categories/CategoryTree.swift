import Foundation

/// Subcategories (#711, «Семья → Жена»): the order of a choice — each top-level category followed by its own — and the
/// words a subcategory is shown with.
enum CategoryTree {
    /// A line of a choice: a subcategory goes under its parent, shifted.
    struct Row: Equatable, Identifiable, Sendable {
        let category: CopyCategory
        /// The parent's name, for a subcategory whose parent is in the list.
        let parentName: String?

        var id: String { category.id }
        var isChild: Bool { parentName != nil }
    }

    /// `categories` as given — already filtered and in the user's order — with each subcategory moved under its parent.
    /// A subcategory whose parent is not in the list (hidden) stays where it was, as a top-level one.
    static func rows(_ categories: [CopyCategory]) -> [Row] {
        let byId = Dictionary(categories.map { ($0.id, $0) }) { first, _ in first }
        let placed = { (category: CopyCategory) -> Bool in category.parentId.map { byId[$0] != nil } ?? false }
        var rows: [Row] = []
        for category in categories where !placed(category) {
            rows.append(Row(category: category, parentName: nil))
            for child in categories where child.parentId == category.id && child.id != category.id {
                rows.append(Row(category: child, parentName: category.name))
            }
        }
        return rows
    }

    /// The categories a new one may go inside: visible top-level ones of the type, not «Другое».
    static func parents(_ categories: [CopyCategory], type: Record.Kind) -> [CopyCategory] {
        categories
            .filter { $0.type == type && !$0.isHidden && !$0.isOther && $0.parentId == nil }
            .sorted { $0.sortOrder < $1.sortOrder }
    }

    /// «Семья · Жена» for a subcategory, the name alone otherwise.
    static func path(of category: CopyCategory, in categories: [CopyCategory]) -> String {
        guard let parentId = category.parentId, let parent = categories.first(where: { $0.id == parentId }) else {
            return category.name
        }
        return "\(parent.name) · \(category.name)"
    }
}

/// What «Новая категория» sends (`POST /api/categories`).
struct NewCategory: Encodable, Equatable, Sendable {
    let type: Record.Kind
    let name: String
    let color: String
    let parentId: String?

    /// The server's limit on a name (`CATEGORY_NAME_MAX_LENGTH`).
    static let nameLimit = 40
    /// The eight pastel tokens a category can take, in the server's order.
    static let colors = ["peach", "rose", "sky", "sand", "lilac", "mint", "butter", "mist"]

    /// A subcategory takes its parent's colour, so it reads as part of it; a top-level one the first colour no visible
    /// category of the type has yet, else the one fewest have.
    static func color(parent: CopyCategory?, existing: [CopyCategory], type: Record.Kind) -> String {
        if let parent { return parent.color }
        let used = existing.filter { $0.type == type && !$0.isHidden }.map(\.color)
        return colors.min { left, right in
            let (l, r) = (used.filter { $0 == left }.count, used.filter { $0 == right }.count)
            return l != r ? l < r : colors.firstIndex(of: left)! < colors.firstIndex(of: right)!
        } ?? "mist"
    }

    /// The name as the server keeps it: spaces collapsed, at most `nameLimit`; `nil` when nothing is left.
    static func clean(_ typed: String) -> String? {
        let words = typed.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !words.isEmpty else { return nil }
        return String(words.prefix(nameLimit))
    }

    /// The category of the type already named so, regardless of case and «ё»: chosen instead of adding a twin (the
    /// server refuses one with 409).
    static func existing(named name: String, type: Record.Kind, in categories: [CopyCategory]) -> CopyCategory? {
        let key = Self.key(name)
        return categories.first { $0.type == type && Self.key($0.name) == key }
    }

    private static func key(_ name: String) -> String {
        (clean(name) ?? "").lowercased(with: Locale(identifier: "ru_RU")).replacingOccurrences(of: "ё", with: "е")
    }
}

/// The category `POST` and `PATCH /api/categories` answer with; it reaches the copy with the next synchronisation.
struct AddedCategory: Decodable, Sendable {
    let id: String
    let type: Record.Kind
    let name: String
    let color: String
    let sortOrder: Int?
    let parentId: String?
    let isHidden: Bool?
    let isOther: Bool?
    let presetKey: String?

    var copy: CopyCategory {
        CopyCategory(
            id: id, type: type, name: name, color: color, isHidden: isHidden ?? false, isOther: isOther ?? false,
            sortOrder: sortOrder ?? 0, presetKey: presetKey, seq: 0, parentId: parentId
        )
    }
}

/// How a screen adds a category (#711): `AppModel.addCategory`, set once at the root; `nil` in previews and the tests
/// of a screen alone — then «Новая категория» is not offered.
typealias CategoryAdder = @MainActor (NewCategory) async -> Result<CopyCategory, RecordsFailure>

/// How «Категории» of the settings changes one (#714): `AppModel.changeCategory`.
typealias CategoryChanger = @MainActor (_ id: String, CategoryChange) async -> Result<CopyCategory, RecordsFailure>
