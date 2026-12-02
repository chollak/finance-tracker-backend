import Foundation
import Testing

/// Kapelka speaks to the user on «вы» in the bot, the Mini App and here (#312, `docs/pastel/design-system.md`,
/// «Содержание и тон»). This reads the app's own sources — the strings of the screens, notices, App Intents and
/// `Info.plist` — and fails on a word of «ты», so a new string cannot slip back.
@Suite("Обращение на «вы»")
struct FormalAddressTests {
    /// `ios/` of this checkout, from this file's place in `ios/KapelkaTests/`.
    private static let iosFolder = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()

    private static let pronouns: Set = ["ты", "тебя", "тебе", "тобой", "твой", "твоя", "твоё", "твое", "твои",
                                        "твоих", "твоим", "твоей", "твою", "твоего", "твоему"]
    /// The imperatives the app used on «ты» before #312, and the common ones a new string would reach for.
    private static let imperatives: Set = [
        "скажи", "напиши", "запиши", "проверь", "укажи", "попробуй", "вставь", "скачай", "нажми", "выбери",
        "открой", "включи", "выключи", "добавь", "сделай", "очисти", "удали", "сократи", "поправь", "подключи",
        "отметь", "листай", "разблокируй", "задай", "перезапусти", "повторяй", "введи", "войди", "зайди",
        "вернись", "отправь", "сохрани", "смотри", "посмотри", "подожди", "открывай", "пиши", "говори", "скопируй",
    ]

    @Test("ни одной строки на «ты» в интерфейсе, уведомлениях, командах и Info.plist")
    func noInformalAddress() throws {
        let sources = try Self.sourceFiles()
        #expect(sources.count > 50, "нашлось только \(sources.count) файлов — путь к исходникам не тот")
        let offenders = try sources.flatMap { try Self.informalStrings(in: $0) }
        #expect(offenders.isEmpty, "на «ты»:\n\(offenders.joined(separator: "\n"))")
    }

    @Test("проверка видит «ты»: глагол, местоимение, «-ешь»")
    func detectsInformal() {
        #expect(Self.isInformal("Нет связи — попробуй позже"))
        #expect(Self.isInformal("Укажи адрес"))
        #expect(Self.isInformal("твои карты"))
        #expect(Self.isInformal("когда открываешь приложение"))
        #expect(!Self.isInformal("Нет связи — попробуйте позже"))
        #expect(!Self.isInformal("Записал, проверьте"))
        #expect(!Self.isInformal("лишь бы не дважды"))
    }

    private static func sourceFiles() throws -> [URL] {
        let app = iosFolder.appendingPathComponent("Kapelka")
        guard let walker = FileManager.default.enumerator(at: app, includingPropertiesForKeys: nil) else { return [] }
        let swift = walker.compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
        return swift + [iosFolder.appendingPathComponent("Config/Info.plist")]
    }

    private static func informalStrings(in file: URL) throws -> [String] {
        let lines = try String(contentsOf: file, encoding: .utf8).components(separatedBy: .newlines)
        let literal = #/"((?:[^"\\]|\\.)*)"/#
        return lines.enumerated().flatMap { index, line -> [String] in
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("//") { return [] }
            let plistValue = file.pathExtension == "plist" ? [line] : []
            let strings = line.matches(of: literal).map { String($0.output.1) } + plistValue
            return strings.filter(isInformal).map { "\(file.lastPathComponent):\(index + 1): \($0)" }
        }
    }

    static func isInformal(_ text: String) -> Bool {
        let words = text.lowercased()
            .components(separatedBy: CharacterSet.letters.inverted)
            .filter { !$0.isEmpty }
        return words.contains { word in
            pronouns.contains(word) || imperatives.contains(word)
                || (word != "лишь" && (word.hasSuffix("ешь") || word.hasSuffix("ёшь") || word.hasSuffix("ишь")))
        }
    }
}
