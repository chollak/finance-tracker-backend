import Foundation

/// The letters in a category's circle where several are chosen from (UX audit 2026-12-06): «П» of «Продукты» and «П»
/// of «Покупки» differed only by colour — two letters, «Пр» and «По», when another name starts the same.
enum CategoryMonogram {
    static func letters(_ name: String, among names: [String]) -> String {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        guard let first = trimmed.first else { return "" }
        let clashes = names.contains { other in
            other != name && other.trimmingCharacters(in: .whitespaces).first.map {
                String($0).lowercased() == String(first).lowercased()
            } == true
        }
        let second = trimmed.dropFirst().first(where: \.isLetter)
        guard clashes, let second else { return String(first).uppercased() }
        return String(first).uppercased() + String(second).lowercased()
    }
}
