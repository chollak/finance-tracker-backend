import Foundation
import Testing
@testable import Kapelka

/// «Записи» across a change of session (#467, #475): what was started in one session — an edit, a refresh — stays in
/// it, whatever the phone is signed in as when the answer comes.
@Suite("Записи: правки и обновления не переходят в другую сессию")
struct RecordsSessionTests {
    private static let otherSession = "other-session-0123456789abcdefghijklmnopq"
    private static let otherAccount = "131184740"

    /// One edit of the four the feed sends with the session of its start.
    enum Edit: String, CaseIterable, Sendable, CustomTestStringConvertible {
        case delete, restore, setCategory, confirm

        var testDescription: String { rawValue }

        var reply: FakeTransport.Reply {
            switch self {
            case .delete: .http(200, body: RecordsReply.deleted("a"))
            case .restore, .setCategory, .confirm: .http(200, body: RecordsReply.one(RecordsReply.record(id: "a")))
            }
        }

        func run(on feed: RecordsFeed) async throws {
            switch self {
            case .delete: try await feed.delete("a")
            case .restore: _ = try await feed.restore("a")
            case .setCategory: _ = try await feed.setCategory("cat-other", of: "a")
            case .confirm: _ = try await feed.confirm("a")
            }
        }
    }

    @Test("ответ на «Вернуть» прошлого аккаунта во время обновления нового не попадает в его страницу (#475)")
    func editOfAccountBeforeStaysOutOfRefresh() async throws {
        let restored = Gate()
        let page = Gate()
        let harness = try RecordsHarness(transport: FakeTransport([
            .held(restored, .http(200, body: RecordsReply.one(RecordsReply.record(id: "old")))),
            .held(page, .http(200, body: RecordsReply.page([RecordsReply.record(id: "new")]))),
        ]))
        let feed = harness.makeFeed()
        let restoring = Task { try await feed.restore("old") }
        #expect(await eventually { await harness.transport.requests.count == 1 })

        harness.settings.signIn(Self.otherSession, account: Self.otherAccount)
        let refreshing = Task { await feed.refresh() }
        #expect(await eventually { await harness.transport.requests.count == 2 })
        // The restore is answered while the new account's page is still on its way
        restored.open()
        _ = try await restoring.value
        page.open()

        guard case let .fresh(snapshot) = await refreshing.value else {
            Issue.record("the server answered")
            return
        }
        #expect(snapshot.page.items.map(\.id) == ["new"])
        #expect(harness.cache.load()?.page.items.map(\.id) == ["new"])
    }

    @Test("правка, начатая в прошлой сессии, уходит с ней, а не с новой (#475)", arguments: Edit.allCases)
    func editGoesWithItsSession(_ edit: Edit) async throws {
        let transport = FakeTransport([edit.reply])
        let settings = TestSettings()
        let reads = Reads()
        // The phone signs in as another account right after the edit read its session: a client that reads the
        // session again sends the edit with the new one
        let client = RecordsClient(
            configuration: {
                defer { if reads.next() == 1 { settings.signIn(Self.otherSession, account: Self.otherAccount) } }
                return settings.recordsAccess
            },
            transport: transport
        )
        let cache = RecordsCacheFile(fileURL: try TestFolders.make().appending(path: "records.json"))
        defer { try? FileManager.default.removeItem(at: cache.fileURL.deletingLastPathComponent()) }

        try await edit.run(on: RecordsFeed(client: client, cache: cache))

        let sent = try #require(await transport.requests.first)
        #expect(sent.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(TestSettings.session)")
    }

    @MainActor
    @Test("имена счетов прошлой сессии не остаются: после выхода без сети строки без имени счёта (#475)")
    func accountNamesOfSessionBeforeStayOut() async throws {
        let answer = Gate()
        let routes = RoutedTransport(
            page: [
                .held(answer, .http(200, body: RecordsReply.page([RecordsReply.record(id: "old")]))),
                .http(200, body: RecordsReply.page([RecordsReply.record(id: "new")])),
            ],
            accounts: [
                .held(answer, .http(200, body: RecordsReply.accounts([RecordsReply.account(id: "acc-card", name: "Карта")]))),
                .failure(.notConnectedToInternet),
            ]
        )
        let list = RecordsList(feed: try RecordsHarness(routes: routes).makeFeed())

        let refreshing = list.startRefresh()
        #expect(await eventually {
            let pages = await routes.pages.requests.count
            let accounts = await routes.accountLists.requests.count
            return pages == 1 && accounts == 1
        })
        list.forget()
        answer.open()
        await refreshing.value

        await list.refresh()
        #expect(list.days.flatMap(\.rows).map(\.id) == ["new"])
        #expect(list.days.flatMap(\.rows).map(\.details) == ["Кафе"])
    }
}

/// How many times the client read its settings.
private final class Reads: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    /// The number of this read, from 1.
    func next() -> Int {
        lock.withLock {
            count += 1
            return count
        }
    }
}
