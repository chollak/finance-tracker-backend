import Foundation

/// What `PATCH /api/categories/:id` changes (#714): any of the name, hidden, the parent. `parent` `.some(nil)` takes a
/// subcategory out to the top level — sent as `null`, not left out.
struct CategoryChange: Equatable, Sendable {
    var name: String?
    var isHidden: Bool?
    var parent: String??

    var isEmpty: Bool { name == nil && isHidden == nil && parent == nil }

    /// The JSON body; `parentId: null` when the parent is taken away.
    var body: Data {
        var fields: [String: Any] = [:]
        if let name { fields["name"] = name }
        if let isHidden { fields["isHidden"] = isHidden }
        if let parent { fields["parentId"] = parent ?? NSNull() }
        return (try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])) ?? Data("{}".utf8)
    }
}
