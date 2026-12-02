/// The string literals of a Swift source, for the checks that read the app's own words (`FormalAddressTests`, #486):
/// `"…"`, `"""…"""` and the raw `#"…"#`, each with the line it starts on; `//` and `/* … */` comments (nested too) are
/// skipped. The code of an interpolation `\(…)` is code: it stands as a space in its literal, and the literals inside it
/// are listed on their own. Spaces in a literal's text are collapsed — the checks read words, and a multi-line literal
/// keeps its indentation and its `\` line breaks otherwise.
enum SwiftLiterals {
    struct Literal: Equatable {
        let line: Int
        let text: String
    }

    static func literals(in source: String) -> [Literal] {
        var scanner = Scanner(source)
        scanner.scanCode(untilParenthesis: false)
        return scanner.found.sorted { $0.start < $1.start }.map { Literal(line: $0.line, text: collapse($0.text)) }
    }

    /// The source without its literals and comments: what the compiler reads as code.
    static func code(of source: String) -> String {
        var scanner = Scanner(source)
        scanner.scanCode(untilParenthesis: false)
        return scanner.code
    }

    private static func collapse(_ text: String) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private struct Scanner {
        let chars: [Character]
        var index = 0
        var line = 1
        var found: [(start: Int, line: Int, text: String)] = []
        var code = ""

        init(_ source: String) {
            // "\r\n" is one Character; as "\n" it counts one line like any other
            chars = Array(source.replacingOccurrences(of: "\r\n", with: "\n"))
        }

        private func peek(_ text: String) -> Bool {
            let wanted = Array(text)
            guard index + wanted.count <= chars.count else { return false }
            return Array(chars[index ..< index + wanted.count]) == wanted
        }

        private mutating func advance() {
            if chars[index] == "\n" { line += 1 }
            index += 1
        }

        /// Code up to the end, or — inside an interpolation — up to its closing `)`
        mutating func scanCode(untilParenthesis: Bool) {
            var depth = 0
            while index < chars.count {
                if peek("//") {
                    while index < chars.count, chars[index] != "\n" { advance() }
                } else if peek("/*") {
                    skipBlockComment()
                } else if chars[index] == "#", let hashes = rawStringHashes() {
                    index += hashes
                    scanLiteral(hashes: hashes)
                } else if chars[index] == "\"" {
                    scanLiteral(hashes: 0)
                } else {
                    let char = chars[index]
                    if untilParenthesis, char == "(" { depth += 1 }
                    if untilParenthesis, char == ")" {
                        if depth == 0 { advance(); return }
                        depth -= 1
                    }
                    code.append(char)
                    advance()
                }
            }
        }

        private mutating func skipBlockComment() {
            var depth = 0
            while index < chars.count {
                if peek("/*") {
                    depth += 1
                    index += 2
                } else if peek("*/") {
                    depth -= 1
                    index += 2
                    if depth == 0 { return }
                } else {
                    advance()
                }
            }
        }

        /// `#"`, `##"`…: how many `#` open a raw literal here; nil when this `#` is not one (`#if`, `#/…/#`)
        private func rawStringHashes() -> Int? {
            var count = 0
            while index + count < chars.count, chars[index + count] == "#" { count += 1 }
            return index + count < chars.count && chars[index + count] == "\"" ? count : nil
        }

        /// From the opening quote; `hashes` > 0 for a raw literal, whose `\` is a plain character
        private mutating func scanLiteral(hashes: Int) {
            let start = index
            let startLine = line
            let multiline = peek("\"\"\"")
            let quotes = multiline ? "\"\"\"" : "\""
            let closing = quotes + String(repeating: "#", count: hashes)
            let escape = "\\" + String(repeating: "#", count: hashes)
            index += quotes.count
            var text = ""
            while index < chars.count {
                if peek(closing) {
                    index += closing.count
                    break
                }
                if !multiline, chars[index] == "\n" { break }
                if peek(escape) {
                    index += escape.count
                    guard index < chars.count else { break }
                    if chars[index] == "(" {
                        index += 1
                        text.append(" ")
                        scanCode(untilParenthesis: true)
                    } else {
                        // An escaped character or a `\` line break: not a word of the text
                        text.append(" ")
                        advance()
                    }
                    continue
                }
                text.append(chars[index])
                advance()
            }
            found.append((start: start, line: startLine, text: text))
        }
    }
}
