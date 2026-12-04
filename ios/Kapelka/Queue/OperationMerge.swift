import Foundation

/// «Склейка» (`ios-offline-sync.md`, раздел 3): an operation right after another of the same record, neither sent, joins
/// it or takes it off.
enum OperationMerge {
    static func adding(_ operation: RecordOperation, to operations: [RecordOperation], sending: UUID?) -> [RecordOperation] {
        guard
            let index = operations.lastIndex(where: { $0.recordId == operation.recordId }),
            operations[index].id != sending
        else { return operations + [operation] }
        var next = operations
        let last = operations[index]
        switch (last.action, operation.action) {
        case let (.edit(first), .edit(later)):
            if let merged = first.merged(with: later) {
                next[index].action = .edit(merged)
            } else {
                // A→B→A: nothing to change
                next.remove(at: index)
            }
        case (.delete, .restore), (.restore, .delete):
            next.remove(at: index)
        default:
            next.append(operation)
        }
        return next
    }
}

/// What the queue tells the copy (#481): the server's answer to an operation, the records a phrase wrote, and that the
/// operations are all gone — then one synchronisation.
struct QueueCopyHooks: Sendable {
    var operationDone: @Sendable (RecordOperation, OperationOutcome) async -> Void = { _, _ in }
    /// The records of a sent capture go into the copy; the deletions it returns go into the queue — those of a ready
    /// record taken back while it may have been on the server (#655, `Capture.undone`).
    var captured: @Sendable (Capture, CaptureReply) async -> [RecordOperation] = { _, _ in [] }
    var operationsDrained: @Sendable () async -> Void = {}
}
