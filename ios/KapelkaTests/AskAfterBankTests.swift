import Foundation
import Testing
@testable import Kapelka

/// «Спросить про перевод» (#897): the answer after a bank's app closes is a phrase of the queue; «нет» is nothing.
@Suite("Спросить про перевод после приложения банка")
struct AskAfterBankTests {
    @Test("пустой ответ и «нет» — ничего; остальное — фраза как есть, без пробелов по краям")
    func phrase() {
        #expect(AskAfterBankCommand.phrase(from: "") == nil)
        #expect(AskAfterBankCommand.phrase(from: "   \n") == nil)
        #expect(AskAfterBankCommand.phrase(from: "Нет") == nil)
        #expect(AskAfterBankCommand.phrase(from: "нет.") == nil)
        #expect(AskAfterBankCommand.phrase(from: " ничего ") == nil)
        #expect(AskAfterBankCommand.phrase(from: "не было") == nil)
        #expect(AskAfterBankCommand.phrase(from: " перевод Ане 200к ") == "перевод Ане 200к")
        #expect(AskAfterBankCommand.phrase(from: "нет связи, такси 30к") == "нет связи, такси 30к")
    }

    @Test("ответ ложится в очередь и сразу отправляется; «нет» не пишет и не отправляет")
    func record() async throws {
        let harness = try QueueHarness()
        let queue = harness.makeQueue()
        let sends = Counter()
        let command = AskAfterBankCommand(queue: queue, send: { await sends.add() })

        #expect(try await command.record("нет") == false)
        #expect(await queue.state().captures.isEmpty)
        #expect(await sends.value == 0)

        #expect(try await command.record("перевод Ане 200к"))
        #expect(await queue.state().captures.map(\.text) == ["перевод Ане 200к"])
        #expect(await sends.value == 1)
    }
}

private actor Counter {
    private(set) var value = 0
    func add() { value += 1 }
}
