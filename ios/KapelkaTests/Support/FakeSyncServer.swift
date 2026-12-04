import Foundation
import Testing
@testable import Kapelka

/// The server's side of `GET /api/sync` played by the contract (`ios-offline-sync.md`, «Маршрут»), while the real one
/// is written in parallel (#480): one counter for the whole database, rows of several users, tombstones, `purged_seq`
/// and `epoch`. Every request is recorded; `interrupt` answers the next requests with something else first.
actor FakeSyncServer: HTTPTransport {
    struct Row {
        let user: String
        let seq: Int
        let entity: String
        let json: Any
    }

    private(set) var rows: [Row] = []
    /// The counter `S`: the last number given in the whole database.
    private(set) var counter = 0
    var purgedSeq = 0
    var epoch = "epoch-1"
    /// Whose rows the session opens.
    var user = CopyFixtures.owner
    private var interruptions: [FakeTransport.Reply] = []
    private var failing: (index: Int, reply: FakeTransport.Reply)?
    /// The numbers the last page brings instead of the contract's empty ones; `cursor` is the counter.
    private var fixedChecks: [String: Any]?
    /// The next contract answer is counted at once and comes only when the gate opens.
    private var holding: Gate?
    private(set) var requests: [URLRequest] = []

    // MARK: - The database

    /// A change of the user's record: the next number.
    func put(_ record: CopyRecord, user: String = CopyFixtures.owner) {
        counter += 1
        var stamped = record
        stamped.seq = counter
        rows.removeAll { $0.entity == "transaction" && ($0.json as? [String: Any])?["id"] as? String == record.id }
        rows.append(Row(user: user, seq: counter, entity: "transaction", json: Self.object(stamped)))
    }

    /// New records of the user, each with the next number: a history of tens of thousands without `put`'s search for
    /// an older row of the same id (#659).
    func putNew(_ records: [CopyRecord], user: String = CopyFixtures.owner) {
        for record in records {
            counter += 1
            var stamped = record
            stamped.seq = counter
            rows.append(Row(user: user, seq: counter, entity: "transaction", json: Self.object(stamped)))
        }
    }

    func putAccount(
        _ id: String = CopyFixtures.card, name: String = "Карта", currency: String = "UZS", user: String = CopyFixtures.owner
    ) {
        counter += 1
        let account = CopyFixtures.account(id, seq: counter, name: name, currency: currency)
        rows.append(Row(user: user, seq: counter, entity: "account", json: Self.object(account)))
    }

    func putCategory(
        _ id: String,
        name: String,
        type: Record.Kind = .expense,
        isHidden: Bool = false,
        color: String = "peach",
        user: String = CopyFixtures.owner
    ) {
        counter += 1
        let category = CopyFixtures.category(id, seq: counter, name: name, type: type, isHidden: isHidden, color: color)
        rows.append(Row(user: user, seq: counter, entity: "category", json: Self.object(category)))
    }

    /// A row removed for good: its tombstone.
    func remove(_ entity: String, _ id: String, user: String = CopyFixtures.owner) {
        counter += 1
        rows.removeAll { $0.entity == entity && ($0.json as? [String: Any])?["id"] as? String == id }
        rows.append(Row(user: user, seq: counter, entity: "deleted", json: ["entity": entity, "id": id, "seq": counter]))
    }

    /// Numbers given to another user: the counter moves past this user's last change.
    func othersWrite(_ count: Int) {
        for index in 0..<count {
            put(CopyFixtures.record("other-\(counter)-\(index)", seq: 0), user: CopyFixtures.otherOwner)
        }
    }

    /// The next requests come with the session of `user`.
    func serve(_ user: String) {
        self.user = user
    }

    /// The database restored from a backup or moved: a new `epoch`.
    func newEpoch(_ value: String) {
        epoch = value
    }

    /// The next requests get these answers before the contract's.
    func interrupt(_ replies: [FakeTransport.Reply]) {
        interruptions.append(contentsOf: replies)
    }

    /// `count` requests are answered by the contract, the one after them gets `reply`.
    func failAfter(_ count: Int, with reply: FakeTransport.Reply) {
        failing = (requests.count + count, reply)
    }

    /// The last page brings these `checks` (balances, total, month); their `cursor` is the counter.
    func checkWith(_ checks: [String: Any]) {
        fixedChecks = checks
    }

    /// The next request's answer is taken from the database at once — the server's snapshot — and given only when
    /// `gate` opens: the copy may change while it is on its way.
    func holdNext(at gate: Gate) {
        holding = gate
    }

    /// The database as an older backup had it.
    func restore(rows kept: [Row], counter seq: Int) {
        rows = kept
        counter = seq
    }

    /// The query of each request: `since`, `epoch`, `limit`.
    func queries() -> [[String: String]] {
        requests.map { request in
            let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
            return Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
        }
    }

    // MARK: - HTTP

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        requests.append(request)
        let url = try #require(request.url)
        if !interruptions.isEmpty {
            return try await FakeTransport([interruptions.removeFirst()]).data(for: request)
        }
        if let failing, failing.index == requests.count - 1 {
            self.failing = nil
            return try await FakeTransport([failing.reply]).data(for: request)
        }
        let query = Dictionary(uniqueKeysWithValues: (URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? [])
            .map { ($0.name, $0.value) })
        let since = Int(query["since"].flatMap { $0 } ?? "0") ?? 0
        let limit = Int(query["limit"].flatMap { $0 } ?? "500") ?? 500
        let asked = query["epoch"].flatMap { $0 }
        let body = answer(since: since, epoch: asked, limit: limit)
        if let gate = holding {
            holding = nil
            try await gate.wait()
        }
        let data = try JSONSerialization.data(withJSONObject: ["success": true, "data": body])
        let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil))
        return (data, response)
    }

    private func answer(since: Int, epoch asked: String?, limit: Int) -> [String: Any] {
        let settings: [String: Any] = ["dailySummary": true, "timezone": "Asia/Tashkent"]
        let rate: [String: Any] = ["effective": ["rateMinor": 1_260_000]]
        var body: [String: Any] = [
            "epoch": epoch, "settings": settings, "usdRate": rate,
            "transactions": [Any](), "accounts": [Any](), "moves": [Any](), "categories": [Any](), "deleted": [Any](),
        ]
        let reset = since > 0 && (since < purgedSeq || since > counter || asked == nil || asked != epoch)
        if reset {
            body.merge(["cursor": 0, "hasMore": false, "reset": true, "checks": NSNull()]) { $1 }
            return body
        }
        let mine = rows.filter { $0.user == user && $0.seq > since && $0.seq <= counter }.sorted { $0.seq < $1.seq }
        let page = Array(mine.prefix(limit))
        let hasMore = mine.count > limit
        for (entity, key) in [("transaction", "transactions"), ("account", "accounts"), ("category", "categories"), ("deleted", "deleted")] {
            body[key] = page.filter { $0.entity == entity }.map(\.json)
        }
        body["cursor"] = hasMore ? page.last!.seq : counter
        body["hasMore"] = hasMore
        body["reset"] = false
        let checks = fixedChecks.map { $0.merging(["cursor": counter]) { $1 } }
            ?? ["cursor": counter, "accounts": [Any](), "totalMinor": 0]
        body["checks"] = hasMore ? NSNull() : checks
        return body
    }

    private static func object(_ value: some Encodable) -> Any {
        let data = try! JSONEncoder().encode(value)
        return try! JSONSerialization.jsonObject(with: data)
    }
}
