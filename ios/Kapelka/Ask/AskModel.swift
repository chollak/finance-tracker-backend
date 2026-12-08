import Foundation

/// A button of the assistant (#896): its words and the action it sends back. The app never reads the action — it goes
/// to `POST /api/ask/apply` as it came, and the server checks it again.
struct AssistantChoice: Decodable, Equatable, Sendable {
    let label: String
    let action: JSONValue
}

/// A change the assistant made (#896): `undo` puts the records back as they were.
struct AssistantDone: Decodable, Equatable, Sendable {
    let undo: JSONValue
}

/// The server's answer to «Спросить Kapelka» (roadmap №9): plain text and the day the facts were counted to. A
/// command over past records (#896) adds what it offers: records to choose from, a confirmation, or «Отменить».
struct AskAnswer: Decodable, Equatable, Sendable {
    let answer: String
    let asOf: String
    var done: AssistantDone?
    var confirm: AssistantChoice?
    var choices: [AssistantChoice]?
}

/// The question to the server, for the model: the answer or what went wrong. `apply` makes an action of an answer
/// and brings the copy on the phone up to the server.
struct AskService: Sendable {
    let ask: @Sendable (String) async -> Result<AskAnswer, RecordsFailure>
    var apply: @Sendable (JSONValue) async -> Result<AskAnswer, RecordsFailure> = { _ in .failure(.notConfigured) }

    static func live(_ client: RecordsClient, copy: OfflineCopy? = nil) -> AskService {
        AskService(
            ask: { question in
                do throws(RecordsFailure) {
                    return .success(try await client.ask(question))
                } catch {
                    return .failure(error)
                }
            },
            apply: { action in
                do throws(RecordsFailure) {
                    let answer = try await client.applyAssistant(action)
                    await copy?.refresh()
                    return .success(answer)
                } catch {
                    return .failure(error)
                }
            }
        )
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
        /// The buttons of a command's answer (#896); none once undone — the undo is the end of it.
        var reply: AskAnswer?
        /// An action of the answer is being made.
        var isActing = false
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
            exchanges[index].reply = answer
        case let .failure(failure):
            exchanges[index].problem = Self.words(failure)
        }
        isAsking = false
    }

    /// Makes an action of an answer (#896): the answer becomes what was done; an undo leaves no button behind.
    func act(_ id: Exchange.ID, _ action: JSONValue, undoing: Bool = false) async {
        guard let index = exchanges.firstIndex(where: { $0.id == id }), !exchanges[index].isActing else { return }
        exchanges[index].isActing = true
        let result = await service.apply(action)
        guard let index = exchanges.firstIndex(where: { $0.id == id }) else { return }
        exchanges[index].isActing = false
        switch result {
        case let .success(answer):
            exchanges[index].answer = answer.answer
            exchanges[index].reply = undoing ? nil : answer
        case let .failure(failure):
            exchanges[index].problem = Self.words(failure)
        }
    }

    static func words(_ failure: RecordsFailure) -> String {
        switch failure {
        case .later(.busy): "Слишком много вопросов подряд — попробуйте через несколько минут."
        case .refused: "Вопрос не принят: он пустой или длиннее \(questionLimit) знаков."
        default: "Ответа нет: \(failure.reason)."
        }
    }
}
