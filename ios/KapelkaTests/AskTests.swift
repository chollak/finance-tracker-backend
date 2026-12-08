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

    @Test("команда над записями (#896): «Удалить» шлёт действие как есть, «Отменить» — его отмену и убирает кнопки")
    func command() async {
        let delete = JSONValue.object(["kind": .string("delete"), "ids": .array([.string("r1")])])
        let restore = JSONValue.object(["kind": .string("restore"), "ids": .array([.string("r1")])])
        final class Applied: @unchecked Sendable { var actions: [JSONValue] = [] }
        let applied = Applied()
        let service = AskService(
            ask: { _ in
                .success(AskAnswer(
                    answer: "Удалить «такси · 18 000 сум · вчера»?", asOf: "2026-12-08",
                    confirm: AssistantChoice(label: "Удалить", action: delete)
                ))
            },
            apply: { action in
                applied.actions.append(action)
                return action == delete
                    ? .success(AskAnswer(answer: "Удалил.", asOf: "2026-12-08", done: AssistantDone(undo: restore)))
                    : .success(AskAnswer(answer: "Вернул как было.", asOf: "2026-12-08", done: AssistantDone(undo: delete)))
            }
        )
        let model = AskModel(service: service)
        await model.ask("удали вчерашнее такси")
        let id = model.exchanges[0].id
        #expect(model.exchanges[0].reply?.confirm?.label == "Удалить")

        await model.act(id, delete)
        #expect(model.exchanges[0].answer == "Удалил.")
        #expect(model.exchanges[0].reply?.done?.undo == restore)

        await model.act(id, restore, undoing: true)
        #expect(applied.actions == [delete, restore])
        #expect(model.exchanges[0].answer == "Вернул как было.")
        #expect(model.exchanges[0].reply == nil)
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

    @Test("POST /api/ask/apply с действием как оно пришло (#896)")
    func apply() async throws {
        let transport = FakeTransport([
            .http(200, body: #"{"success":true,"data":{"answer":"Удалил.","asOf":"2026-12-08","done":{"undo":{"kind":"restore","ids":["r1"]}}}}"#),
        ])
        let settings = TestSettings()
        let client = RecordsClient(configuration: { settings.recordsAccess }, transport: transport)
        let action = JSONValue.object([
            "kind": .string("update"),
            "edits": .array([.object(["id": .string("r1"), "fields": .object(["amountMinor": .number(2_400_000)])])]),
        ])

        let answer = try await client.applyAssistant(action)
        #expect(answer.answer == "Удалил.")
        #expect(answer.done?.undo == .object(["kind": .string("restore"), "ids": .array([.string("r1")])]))

        let request = try #require(await transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "\(base)/api/ask/apply")
        let body = try #require(request.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: Any] })
        let sent = try #require(body["action"] as? [String: Any])
        #expect(sent["kind"] as? String == "update")
        let edits = try #require(sent["edits"] as? [[String: Any]])
        #expect((edits.first?["fields"] as? [String: Any])?["amountMinor"] as? Int == 2_400_000)
    }
}
