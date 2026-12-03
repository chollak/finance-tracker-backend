import Foundation
@testable import Kapelka

/// The copy, its synchronisation and the queue with operations, each over its own scripted server (#481): phrases go to
/// `queue.transport`, the session's operations to `edits`, `GET /api/sync` to `server`.
final class OfflineHarness: Sendable {
    let stores: StoreHarness
    let queues: QueueHarness
    let edits: FakeTransport
    let server: FakeSyncServer
    let ended: EndedSessions
    let queue: CaptureQueue
    let sync: CopySync
    let copy: OfflineCopy
    /// The check's memory: which server numbers Home shows (#521).
    let balanceCheck = MemoryBalanceCheck()

    init(phrases: [FakeTransport.Reply] = [], edits: [FakeTransport.Reply] = []) throws {
        let stores = try StoreHarness()
        self.stores = stores
        let queues = try QueueHarness(transport: FakeTransport(phrases))
        self.queues = queues
        let editsTransport = FakeTransport(edits)
        self.edits = editsTransport
        let server = FakeSyncServer()
        self.server = server
        let ended = EndedSessions()
        self.ended = ended
        let settings = queues.settings
        let clock = queues.clock
        let store = stores.store
        let later = Later<OfflineCopy>()
        let sync = CopySync(
            store: store,
            client: SyncClient(configuration: { settings.recordsAccess }, transport: server, signedOut: { ended.add($0) }),
            now: { clock.now },
            accountChanged: { await later.value?.accountChanged(to: $0) }
        )
        self.sync = sync
        let queue = queues.makeQueue(
            operations: OperationClient(
                configuration: { settings.recordsAccess },
                transport: editsTransport,
                signedOut: { ended.add($0) }
            ),
            hooks: OfflineCopy.hooks(store: store, sync: { await sync.sync() })
        )
        self.queue = queue
        copy = OfflineCopy(
            store: store, queue: queue, sync: sync, numbers: balanceCheck, now: { clock.now }, sendsAtOnce: false
        )
        later.set(copy)
    }

    var store: LocalStore { stores.store }
    var settings: TestSettings { queues.settings }

    /// The copy after a first synchronisation from the server: «rec-1» — 25 000 сум «Продукты», «кофе», expense on
    /// «Карта».
    func seeded(_ records: [CopyRecord] = [CopyFixtures.record("rec-1", seq: 0)]) async throws {
        await server.putAccount()
        await server.putCategory(CopyFixtures.food, name: "Продукты")
        await server.putCategory(CopyFixtures.cafe, name: "Кафе")
        await server.putCategory(CopyFixtures.salary, name: "Зарплата", type: .income)
        for record in records {
            await server.put(record)
        }
        guard await sync.sync(.pull) == .synced else { throw SeedFailed() }
    }

    struct SeedFailed: Error {}

    /// The bodies of the operations sent, as JSON objects.
    func sentBodies() async throws -> [[String: Any]] {
        try await edits.requests.compactMap { request in
            guard let body = request.httpBody else { return nil }
            return try JSONSerialization.jsonObject(with: body) as? [String: Any]
        }
    }

    /// «METHOD /path» of each operation sent.
    func sentRoutes() async -> [String] {
        await edits.requests.map { "\($0.httpMethod ?? "?") \($0.url?.path() ?? "")" }
    }
}

/// What the server answers to the operations (`docs/pastel/api.md`; `handleControllerError`).
enum OperationReply {
    static func record(_ record: CopyRecord, conflicts: String? = nil) -> FakeTransport.Reply {
        var object = try! JSONSerialization.jsonObject(with: try! JSONEncoder().encode(record)) as! [String: Any]
        object.removeValue(forKey: "seq")
        if let conflicts {
            object["conflicts"] = try! JSONSerialization.jsonObject(with: Data(conflicts.utf8))
        }
        let data = try! JSONSerialization.data(withJSONObject: ["success": true, "data": object])
        return .http(200, body: String(decoding: data, as: UTF8.self))
    }

    static let deleted: FakeTransport.Reply = .http(
        200,
        body: #"{"success":true,"data":{"message":"Transaction deleted","id":"rec-1"}}"#
    )

    /// `ErrorFactory.authorization` through `handleControllerError`: a record of another account.
    static let otherAccountsRecord: FakeTransport.Reply = .http(
        403,
        body: #"{"success":false,"error":{"code":"AUTHORIZATION_ERROR","message":"You do not have permission to access this transaction","timestamp":"2026-12-02T10:00:00.000Z"}}"#
    )

    static let accessNotAllowed: FakeTransport.Reply = .http(
        403,
        body: #"{"success":false,"error":"This Telegram account has no access","code":"ACCESS_NOT_ALLOWED"}"#
    )

    static let sessionEnded: FakeTransport.Reply = .http(
        401,
        body: #"{"success":false,"error":"Authentication required","code":"AUTH_REQUIRED"}"#
    )

    static let gone: FakeTransport.Reply = .http(
        404,
        body: #"{"success":false,"error":{"code":"NOT_FOUND","message":"Transaction not found: rec-1","timestamp":"2026-12-02T10:00:00.000Z","context":{"resource":"transaction"}}}"#
    )
}
