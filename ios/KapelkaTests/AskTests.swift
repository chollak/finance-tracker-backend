import Foundation
import Testing
@testable import Kapelka

/// «Спросить Kapelka» (roadmap №9): the question as it goes, the answers in order, the failures in words.
@MainActor
@Suite("Спросить Kapelka")
struct AskTests {
    final class Asked: @unchecked Sendable {
        var questions: [String] = []
    }

    private static func service(_ asked: Asked, answer: Result<AskAnswer, RecordsFailure>) -> AskService {
        AskService(ask: { question in
            asked.questions.append(question)
            return answer
        })
    }

    @Test("вопрос — одной строкой без лишних пробелов; пустой и длинный не уходят")
    func clean() {
        #expect(AskModel.clean("  сколько\n  на еду? ") == "сколько на еду?")
        #expect(AskModel.clean("   ") == nil)
        #expect(AskModel.clean(String(repeating: "я", count: AskModel.questionLimit)) != nil)
        #expect(AskModel.clean(String(repeating: "я", count: AskModel.questionLimit + 1)) == nil)
    }

    @Test("ответ встаёт под вопрос, поле очищается; подсказка уходит как вопрос")
    func answers() async {
        let asked = Asked()
        let model = AskModel(service: Self.service(asked, answer: .success(AskAnswer(answer: "На еду.", asOf: "2026-12-07"))))
        #expect(!model.canAsk)
        model.question = " Куда ушли деньги? "
        #expect(model.canAsk)
        await model.ask()
        await model.ask(AskModel.suggestions[0])

        #expect(asked.questions == ["Куда ушли деньги?", AskModel.suggestions[0]])
        #expect(model.question.isEmpty)
        #expect(model.exchanges.map(\.question) == ["Куда ушли деньги?", AskModel.suggestions[0]])
        #expect(model.exchanges.map(\.answer) == ["На еду.", "На еду."])
        #expect(!model.isAsking)
    }

    @Test("сбой — словами под вопросом")
    func failures() async {
        let busy = AskModel(service: Self.service(Asked(), answer: .failure(.later(.busy))))
        await busy.ask("Сколько?")
        #expect(busy.exchanges.first?.problem == "Слишком много вопросов подряд — попробуйте через несколько минут.")
        #expect(busy.exchanges.first?.answer == nil)

        let offline = AskModel(service: Self.service(Asked(), answer: .failure(.later(.offline))))
        await offline.ask("Сколько?")
        #expect(offline.exchanges.first?.problem == "Ответа нет: нет связи.")
    }
}

@Suite("Клиент записей: вопрос Kapelka")
struct AskClientTests {
    private let base = "https://kapelka-pc.example-tailnet.ts.net"

    @Test("POST /api/ask с вопросом; ждёт дольше обычного")
    func request() async throws {
        let transport = FakeTransport([
            .http(200, body: #"{"success":true,"data":{"answer":"Еда — 50 000 сум.","asOf":"2026-12-07"}}"#),
        ])
        let settings = TestSettings()
        let client = RecordsClient(configuration: { settings.recordsAccess }, transport: transport)

        let answer = try await client.ask("Сколько на еду?")
        #expect(answer == AskAnswer(answer: "Еда — 50 000 сум.", asOf: "2026-12-07"))

        let request = try #require(await transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "\(base)/api/ask")
        #expect(request.timeoutInterval == 40)
        let body = try #require(request.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: String] })
        #expect(body == ["question": "Сколько на еду?"])
    }
}
