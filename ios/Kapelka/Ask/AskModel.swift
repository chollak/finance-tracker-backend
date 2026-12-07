import Foundation

/// The server's answer to «Спросить Kapelka» (roadmap №9): plain text and the day the facts were counted to.
struct AskAnswer: Decodable, Equatable, Sendable {
    let answer: String
    let asOf: String
}

/// The question to the server, for the model: the answer or what went wrong.
struct AskService: Sendable {
    let ask: @Sendable (String) async -> Result<AskAnswer, RecordsFailure>

    static func live(_ client: RecordsClient) -> AskService {
        AskService(ask: { question in
            do throws(RecordsFailure) {
                return .success(try await client.ask(question))
            } catch {
                return .failure(error)
            }
        })
    }
}

/// «Спросить Kapelka» (roadmap №9): a question about one's own money, answered by the AI from the server's totals of
/// the last six months. The questions and answers live while the screen is open — they are not kept on the phone.
@MainActor
@Observable
final class AskModel {
    struct Exchange: Identifiable, Equatable {
        let id = UUID()
        let question: String
        var answer: String?
        var problem: String?
    }

    /// The server's limit.
    static let questionLimit = 300
    /// Questions to start from, as chips under the field.
    static let suggestions = [
        "Куда ушло больше всего в этом месяце?",
        "Сколько я трачу на еду в месяц?",
        "Какой месяц был самым дорогим?",
        "Где я трачу больше обычного?",
    ]

    var question = ""
    private(set) var exchanges: [Exchange] = []
    private(set) var isAsking = false

    private let service: AskService

    init(service: AskService) {
        self.service = service
    }

    /// The question as it goes: one line of spaces, trimmed; nil when empty or over the limit.
    static func clean(_ text: String) -> String? {
        let words = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return words.isEmpty || words.count > questionLimit ? nil : words
    }

    var canAsk: Bool { !isAsking && Self.clean(question) != nil }

    /// Asks the typed question, or `text` — a chip.
    func ask(_ text: String? = nil) async {
        guard !isAsking, let cleaned = Self.clean(text ?? question) else { return }
        isAsking = true
        question = ""
        exchanges.append(Exchange(question: cleaned))
        let index = exchanges.count - 1
        switch await service.ask(cleaned) {
        case let .success(answer):
            exchanges[index].answer = answer.answer
        case let .failure(failure):
            exchanges[index].problem = Self.words(failure)
        }
        isAsking = false
    }

    static func words(_ failure: RecordsFailure) -> String {
        switch failure {
        case .later(.busy): "Слишком много вопросов подряд — попробуйте через несколько минут."
        case .refused: "Вопрос не принят: он пустой или длиннее \(questionLimit) знаков."
        default: "Ответа нет: \(failure.reason)."
        }
    }
}
