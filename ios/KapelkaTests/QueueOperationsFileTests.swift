import Foundation
import Testing
@testable import Kapelka

/// The operations and notes in `captures.json` (#481, review of PR #490): a file of an older build reads, and one
/// operation the phone cannot read takes only itself off the queue.
@Suite("Операции в файле очереди (#481)")
struct QueueOperationsFileTests {
    private static func operation(_ recordId: String) throws -> String {
        let operation = RecordOperation(
            id: UUID(), recordId: recordId, owner: CopyFixtures.owner, action: .delete,
            queuedAt: Date(timeIntervalSinceReferenceDate: 786_000_100)
        )
        return String(decoding: try JSONEncoder().encode(operation), as: UTF8.self)
    }

    @Test("файл сборки до #481 — без operations и notes — читается, фраза на месте")
    func olderFile() async throws {
        let harness = try QueueHarness()
        _ = try await harness.makeQueue().add("кофе 25к")
        var object = try #require(
            try JSONSerialization.jsonObject(with: Data(contentsOf: harness.store.fileURL)) as? [String: Any]
        )
        object.removeValue(forKey: "operations")
        object.removeValue(forKey: "notes")
        try JSONSerialization.data(withJSONObject: object).write(to: harness.store.fileURL)

        let state = await harness.makeQueue().state()

        #expect(state.captures.map(\.text) == ["кофе 25к"])
        #expect(state.operations.isEmpty)
        #expect(state.notes.isEmpty)
        let folder = harness.store.fileURL.deletingLastPathComponent()
        #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false)) == ["captures.json"])
    }

    @Test("одна нечитаемая операция снимается одна, остальные на месте")
    func oneUnreadableOperation() throws {
        let future = #"{"id":"\#(UUID().uuidString)","recordId":"rec-2","owner":"1","action":{"merge":{}},"queuedAt":786000200}"#
        let file = """
            {"captures":[],"operations":[\(try Self.operation("rec-1")),\(future),\
            \(try Self.operation("rec-3"))],"notes":[]}
            """

        let state = try JSONDecoder().decode(QueueState.self, from: Data(file.utf8))

        #expect(state.operations.map(\.recordId) == ["rec-1", "rec-3"])
    }

    @Test("одна нечитаемая заметка снимается одна")
    func oneUnreadableNote() throws {
        let note = OperationNote(id: UUID(), recordId: "rec-1", kind: .rejected("запись уже удалена"), at: Date(timeIntervalSinceReferenceDate: 786_000_300))
        let readable = String(decoding: try JSONEncoder().encode(note), as: UTF8.self)
        let file = #"{"captures":[],"notes":[\#(readable),{"id":"x","kind":{"later":{}}}]}"#

        let state = try JSONDecoder().decode(QueueState.self, from: Data(file.utf8))

        #expect(state.notes == [note])
    }
}
