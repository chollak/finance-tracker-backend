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
        "верни", "обнови", "отмени", "оставь", "найди", "убери", "смени", "дождись",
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

    @Test("проверка видит и эти формы (#486)", arguments: [
        "Верни запись и обнови список", "Отмени вход", "Оставь как есть", "Найди запись", "Убери из очереди",
        "Смени адрес", "Дождись ответа",
    ])
    func detectsMoreImperatives(text: String) {
        #expect(Self.isInformal(text))
    }

    @Test("на «вы» эти же глаголы проходят")
    func acceptsFormalImperatives() {
        #expect(!Self.isInformal("Верните запись и обновите список"))
        #expect(!Self.isInformal("Отмените вход, оставьте как есть, найдите, уберите, смените, дождитесь"))
    }

    @Test("строки читаются из \"\"\"…\"\"\", а не из комментариев (#486)")
    func readsLiteralsNotComments() {
        let source = #"""
            let a = "Записал" // скажи "попробуй"
            /* старое: "нажми" и /* вложенный "открой" */ */
            let b = """
                Верни запись \
                и обнови список
                """
            let c = "Сумма \(x ? "есть" : "нет") — ок"
            """#
        let found = SwiftLiterals.literals(in: source)
        #expect(found.map(\.text) == ["Записал", "Верни запись и обнови список", "Сумма — ок", "есть", "нет"])
        #expect(found.map(\.line) == [1, 3, 7, 7, 7])
        #expect(Self.informalStrings(in: source, file: "Пример.swift") == ["Пример.swift:3: Верни запись и обнови список"])
    }

    private static func sourceFiles() throws -> [URL] {
        let app = iosFolder.appendingPathComponent("Kapelka")
        guard let walker = FileManager.default.enumerator(at: app, includingPropertiesForKeys: nil) else { return [] }
        let swift = walker.compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
        return swift + [iosFolder.appendingPathComponent("Config/Info.plist")]
    }

    private static func informalStrings(in file: URL) throws -> [String] {
        try informalStrings(in: String(contentsOf: file, encoding: .utf8), file: file.lastPathComponent)
    }

    /// A Swift source by its string literals, comments left out (`SwiftLiterals`); `Info.plist` line by line.
    static func informalStrings(in source: String, file: String) -> [String] {
        let strings = file.hasSuffix(".plist")
            ? source.components(separatedBy: .newlines).enumerated().map { (line: $0 + 1, text: $1) }
            : SwiftLiterals.literals(in: source).map { (line: $0.line, text: $0.text) }
        return strings.filter { isInformal($0.text) }.map { "\(file):\($0.line): \($0.text)" }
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
