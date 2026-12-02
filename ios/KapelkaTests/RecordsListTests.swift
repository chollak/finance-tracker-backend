import Foundation
import Testing
@testable import Kapelka

/// The tab «Записи» against the server (FT-220): the first page and the account names on opening the tab, the next
/// page while scrolling, the copy on disk without a network. It refreshes on opening the tab, on coming back to the
/// app, on a pull and after the queue wrote a record — never on a timer.
@MainActor
@Suite("Записи: вкладка")
struct RecordsListTests {
    private static let accounts = RecordsReply.accounts([
        RecordsReply.account(id: "acc-card", name: "Карта"),
        RecordsReply.account(id: "acc-cash", name: "Наличные"),
    ])

    private func page(_ ids: [String], next: String? = nil, date: String = "2026-10-29") -> FakeTransport.Reply {
        .http(200, body: RecordsReply.page(ids.map { RecordsReply.record(id: $0, date: date) }, nextCursor: next))
    }

    private func list(_ harness: RecordsHarness) -> RecordsList {
        let clock = harness.clock
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tashkent")!
        return RecordsList(feed: harness.makeFeed(), now: { clock.now }, calendar: calendar)
    }

    private func ids(_ list: RecordsList) -> [String] {
        list.days.flatMap(\.rows).map(\.id)
    }

    @Test("открыл вкладку — первая страница с сервера по дням, в строке имя счёта")
    func opensWithFirstPage() async throws {
        let routes = RoutedTransport(
            page: [.http(200, body: RecordsReply.page([
                RecordsReply.record(id: "a"),
                RecordsReply.record(id: "b", date: "2026-10-28", accountId: "acc-cash"),
            ]))],
            accounts: [.http(200, body: Self.accounts)]
        )
        let harness = try RecordsHarness(routes: routes)
        let list = list(harness)

        await list.rootViewChanged(onScreen: true)

        #expect(list.screen == .list)
        #expect(list.days.map(\.title) == ["Сегодня", "Вчера"])
        #expect(list.days.flatMap(\.rows).map(\.details) == ["Кафе · Карта", "Кафе · Наличные"])
        #expect(list.caption(at: harness.clock.now) == "Обновлено только что")
        #expect(list.hasMore == false)
    }

    @Test("следующая страница — при прокрутке, с курсором прошлой; после последней запросов нет")
    func nextPageWhileScrolling() async throws {
        let routes = RoutedTransport(
            page: [page(["a", "b"], next: "cursor-1"), page(["c"], date: "2026-10-27")],
            accounts: [.http(200, body: Self.accounts)]
        )
        let list = list(try RecordsHarness(routes: routes))
        await list.refresh()
        #expect(list.hasMore)

        await list.loadMore()
        #expect(ids(list) == ["a", "b", "c"])
        #expect(list.days.map(\.title) == ["Сегодня", "27 октября"])
        #expect(list.hasMore == false)
        let second = try #require(await routes.pages.requests.last?.url)
        #expect(second.query()?.contains("cursor=cursor-1") == true)

        await list.loadMore()
        #expect(await routes.pages.requests.count == 2)
    }

    @Test("запись, удалённая через API или в Mini App, пропадает после обновления")
    func deletedElsewhereGoesOnRefresh() async throws {
        let routes = RoutedTransport(page: [page(["a", "b"]), page(["b"])])
        let list = list(try RecordsHarness(routes: routes))

        await list.refresh()
        #expect(ids(list) == ["a", "b"])
        await list.refresh()
        #expect(ids(list) == ["b"])
    }

    @Test("обновление после прокрутки — снова первая страница; запоздавшая следующая страница не ложится")
    func refreshDropsLatePage() async throws {
        let answer = Gate()
        let routes = RoutedTransport(page: [
            page(["a"], next: "cursor-1"),
            .held(answer, page(["old"], date: "2026-10-27")),
            page(["new", "a"], next: "cursor-2"),
            page(["b"], date: "2026-10-27"),
        ])
        let list = list(try RecordsHarness(routes: routes))
        await list.refresh()

        async let late: Void = list.loadMore()
        #expect(await eventually { await routes.pages.requests.count == 2 })
        await list.refresh()
        answer.open()
        await late
        #expect(ids(list) == ["new", "a"])

        await list.loadMore()
        #expect(ids(list) == ["new", "a", "b"])
        let last = try #require(await routes.pages.requests.last?.url)
        #expect(last.query()?.contains("cursor=cursor-2") == true)
    }

    @Test("обновление с той же первой страницей, пока следующая в пути, — конец списка новый и просит её снова")
    func sameCursorAfterRefresh() async throws {
        let answer = Gate()
        let routes = RoutedTransport(page: [
            page(["a"], next: "cursor-1"),
            .held(answer, page(["old"], date: "2026-10-27")),
            page(["a"], next: "cursor-1"),
            page(["b"], date: "2026-10-27"),
        ])
        let list = list(try RecordsHarness(routes: routes))
        await list.refresh()
        let before = try #require(list.nextPageKey)

        async let late: Void = list.loadMore()
        #expect(await eventually { await routes.pages.requests.count == 2 })
        await list.refresh()
        // The row at the list's end is a new one: on screen it asks for the page again by itself
        #expect(list.nextPageKey != before)
        answer.open()
        await late
        #expect(ids(list) == ["a"])

        await list.loadMore()
        #expect(ids(list) == ["a", "b"])
        #expect(list.nextPageKey == nil)
    }

    @Test("следующая страница без связи — «Нет связи», строки на месте; потом догружается")
    func nextPageOffline() async throws {
        let routes = RoutedTransport(page: [page(["a"], next: "cursor-1"), .failure(.notConnectedToInternet), page(["b"])])
        let list = list(try RecordsHarness(routes: routes))
        await list.refresh()

        await list.loadMore()
        #expect(ids(list) == ["a"])
        #expect(list.moreProblem == .later(.offline))
        #expect(list.moreProblem?.message == "Нет связи — попробуйте позже")
        #expect(list.hasMore)

        await list.loadMore()
        #expect(ids(list) == ["a", "b"])
        #expect(list.moreProblem == nil)
    }

    @Test("без связи после перезапуска — сразу кэш, затем «Нет связи · обновлено в 14:32»; без имён счетов")
    func offlineShowsCache() async throws {
        let answer = Gate()
        let routes = RoutedTransport(
            page: [page(["a", "b"]), .held(answer, .failure(.notConnectedToInternet))],
            accounts: [.http(200, body: Self.accounts), .failure(.notConnectedToInternet)]
        )
        let harness = try RecordsHarness(routes: routes)
        await list(harness).refresh()
        harness.clock.advance(by: 3600)

        let restarted = list(harness)
        async let refreshing: Void = restarted.refresh()
        #expect(await eventually { @MainActor in restarted.days.isEmpty == false })
        #expect(ids(restarted) == ["a", "b"])
        answer.open()
        await refreshing

        #expect(restarted.screen == .list)
        #expect(restarted.caption(at: harness.clock.now) == "Нет связи · обновлено в 14:32")
        #expect(restarted.days.flatMap(\.rows).map(\.details) == ["Кафе", "Кафе"])
    }

    @Test("счета не ответили — прошлые имена остаются")
    func accountsKeptWhenTheyFail() async throws {
        let routes = RoutedTransport(
            page: [page(["a"]), page(["a"])],
            accounts: [.http(200, body: Self.accounts), .http(502, body: "Bad Gateway")]
        )
        let harness = try RecordsHarness(routes: routes)
        let list = list(harness)
        await list.refresh()
        await list.refresh()

        #expect(list.days.flatMap(\.rows).map(\.details) == ["Кафе · Карта"])
        #expect(list.caption(at: harness.clock.now) == "Обновлено только что")
    }

    @Test("нет адреса или токена — экран с «Настройки», запросов нет")
    func notConfigured() async throws {
        let routes = RoutedTransport()
        let list = list(try RecordsHarness(routes: routes, settings: TestSettings(configured: false)))

        await list.refresh()

        #expect(list.screen == .notConfigured)
        #expect(await routes.pages.requests.isEmpty)
        #expect(await routes.accountLists.requests.isEmpty)
    }

    @Test("пусто — «Записей пока нет»; неверный токен без кэша — экран токена; ПК молчит без кэша — «Сервер не ответил»")
    func emptyScreens() async throws {
        let routes = RoutedTransport(page: [
            .http(200, body: RecordsReply.page([])),
            .http(401, body: ServerReply.invalidToken),
        ])
        let harness = try RecordsHarness(routes: routes)
        let list = list(harness)
        #expect(list.screen == .loading)

        await list.refresh()
        #expect(list.screen == .empty)

        await list.refresh()
        #expect(list.screen == .signedOut)

        let asleep = self.list(try RecordsHarness(routes: RoutedTransport(page: [.failure(.timedOut)])))
        await asleep.refresh()
        #expect(asleep.screen == .failed(.later(.noAnswer)))
    }

    @Test("сессия кончилась при кэше — список и подпись «нужно войти»")
    func signedOutWithCache() async throws {
        let routes = RoutedTransport(page: [page(["a"]), .http(401, body: ServerReply.invalidToken)])
        let harness = try RecordsHarness(routes: routes)
        let list = list(harness)
        await list.refresh()
        await list.refresh()

        #expect(list.screen == .list)
        #expect(list.caption(at: harness.clock.now) == "Нужно войти · обновлено в 14:32")
    }

    /// What the server or the network does, one reply for each reason of #282. Read by `@Test` off the main actor.
    nonisolated private static let reasons: [(FakeTransport.Reply, RecordsFailure, String)] = [
        (.failure(.notConnectedToInternet), .later(.offline), "Нет связи"),
        // Tailscale off: the name of the PC in the tailnet does not resolve
        (.failure(.cannotFindHost), .later(.offline), "Нет связи"),
        // The PC asleep: the request runs out of time
        (.failure(.timedOut), .later(.noAnswer), "Сервер не ответил"),
        (.http(502, body: "Bad Gateway"), .later(.noAnswer), "Сервер не ответил"),
        (.http(500, body: #"{"success":false,"error":{"code":"INTERNAL_ERROR","message":"x"}}"#), .later(.noAnswer), "Сервер не ответил"),
        (.http(200, body: "<html>Wi-Fi login</html>"), .later(.noAnswer), "Сервер не ответил"),
        (.http(404, body: RecordsReply.routeNotFound), .later(.noAnswer), "Сервер не ответил"),
        (.http(429, body: ServerReply.rateLimited, headers: ["Retry-After": "60"]), .later(.busy), "Сервер просит подождать"),
        (.http(400, body: RecordsReply.categoryTypeMismatch), .refused, "Сервер не принял запрос"),
        (.http(409, body: ""), .refused, "Сервер не принял запрос"),
    ]

    @Test("без кэша экран называет причину: нет связи, сервер не ответил, просит подождать, не принял запрос (#282)", arguments: RecordsListTests.reasons)
    func screenWithoutCache(reply: FakeTransport.Reply, failure: RecordsFailure, reason: String) async throws {
        let harness = try RecordsHarness(routes: RoutedTransport(page: [reply]))
        let list = list(harness)

        await list.refresh()

        #expect(list.screen == .failed(failure))
        #expect(list.days.isEmpty)
        // The screen's title and the line over the list are the same words
        #expect(failure.title == reason)
        #expect(list.caption(at: harness.clock.now) == reason)
    }

    @Test("с кэшем — список и над ним причина: «Сервер не ответил · обновлено в 14:32» (#282)", arguments: RecordsListTests.reasons)
    func captionWithCache(reply: FakeTransport.Reply, failure _: RecordsFailure, reason: String) async throws {
        let harness = try RecordsHarness(routes: RoutedTransport(page: [page(["a"]), reply]))
        let list = list(harness)
        await list.refresh()

        await list.refresh()

        #expect(list.screen == .list)
        #expect(ids(list) == ["a"])
        #expect(list.caption(at: harness.clock.now) == "\(reason) · обновлено в 14:32")
    }

    @Test(
        "плашка правки называет причину: «Сервер не ответил — попробуйте позже», строка на месте (#282)",
        arguments: [
            (FakeTransport.Reply.failure(.notConnectedToInternet), "Нет связи — попробуйте позже"),
            (.failure(.timedOut), "Сервер не ответил — попробуйте позже"),
            (.http(503, body: ""), "Сервер не ответил — попробуйте позже"),
            (.http(429, body: ServerReply.rateLimited, headers: ["Retry-After": "60"]), "Сервер просит подождать — попробуйте позже"),
            (.http(400, body: RecordsReply.categoryTypeMismatch), "Сервер не принял запрос"),
        ]
    )
    func editBarSaysWhy(reply: FakeTransport.Reply, message: String) async throws {
        let list = list(try RecordsHarness(routes: RoutedTransport(page: [page(["a", "b"])], edits: [reply])))
        await list.refresh()

        await list.delete("b")

        #expect(ids(list) == ["a", "b"])
        #expect(list.notice?.text == message)
    }

    @Test("сменили адрес, новый не отвечает — записей прошлого сервера на экране нет")
    func otherAddress() async throws {
        let routes = RoutedTransport(page: [page(["a"]), .failure(.cannotConnectToHost)])
        let harness = try RecordsHarness(routes: routes)
        let list = list(harness)
        await list.refresh()

        harness.settings.set(ServerConfiguration(baseURL: URL(string: "https://other.example.ts.net")!, token: TestSettings.token))
        await list.refresh()

        #expect(list.days.isEmpty)
        #expect(list.screen == .failed(.later(.noAnswer)))
    }

    @Test("без связи прокрученные страницы остаются на экране")
    func offlineKeepsScrolledPages() async throws {
        let routes = RoutedTransport(page: [page(["a"], next: "cursor-1"), page(["b"]), .failure(.notConnectedToInternet)])
        let harness = try RecordsHarness(routes: routes)
        let list = list(harness)
        await list.refresh()
        await list.loadMore()

        await list.refresh()

        #expect(ids(list) == ["a", "b"])
        #expect(list.caption(at: harness.clock.now) == "Нет связи · обновлено в 14:32")
    }

    @Test("обновляется при открытии вкладки и возврате в приложение; после отправки очереди — только на экране")
    func refreshTriggers() async throws {
        let routes = RoutedTransport(page: [page(["a"]), page(["a"]), page(["a"]), page(["a"])])
        let list = list(try RecordsHarness(routes: routes))

        await list.rootViewChanged(onScreen: false)
        await list.queueWroteRecords()
        #expect(await routes.pages.requests.isEmpty)

        // Opened the tab
        await list.rootViewChanged(onScreen: true)
        #expect(await routes.pages.requests.count == 1)
        // The queue wrote a record while the list is on screen
        await list.queueWroteRecords()
        #expect(await routes.pages.requests.count == 2)
        // Left the app and came back
        await list.rootViewChanged(onScreen: false)
        await list.queueWroteRecords()
        #expect(await routes.pages.requests.count == 2)
        await list.rootViewChanged(onScreen: true)
        #expect(await routes.pages.requests.count == 3)
    }

    @Test("обновления подряд, пока первое в пути, — одно следом, а не по одному на каждое и не два сразу")
    func refreshesJoin() async throws {
        let answer = Gate()
        let routes = RoutedTransport(page: [
            .held(answer, page(["a"])),
            page(["new", "a"]),
            page(["extra"]),
        ])
        let list = list(try RecordsHarness(routes: routes))

        async let first: Void = list.refresh()
        #expect(await eventually { await routes.pages.requests.count == 1 })
        // Tasks of the main actor start on it in the order made, before the test goes on after its yield: both
        // calls have joined the refresh in flight when its page comes
        let second = Task { await list.refresh() }
        let third = Task { await list.refresh() }
        await Task.yield()
        answer.open()
        _ = await (first, second.value, third.value)

        #expect(await routes.pages.requests.count == 2)
        // The pass after waits for the first: the pages go one by one
        #expect(await routes.pages.maxInFlight == 1)
        #expect(ids(list) == ["new", "a"])
    }

    @Test("сессия кончилась или вошёл другой — на экране ничего от прошлого входа (#467)")
    func forgetsTheSessionBefore() async throws {
        let routes = RoutedTransport(page: [page(["a", "b"], next: "cursor-1")], accounts: [.http(200, body: Self.accounts)])
        let list = list(try RecordsHarness(routes: routes))
        await list.refresh()
        #expect(ids(list) == ["a", "b"])

        list.forget()
        #expect(ids(list).isEmpty)
        #expect(list.screen == .loading)
        #expect(list.status == nil)
        #expect(!list.hasMore)
        #expect(list.record(id: "a") == nil)
    }

    @Test("обновление прошлой сессии, пришедшее после выхода, на экран не попадает (#467)")
    func refreshOfSessionBeforeStaysOut() async throws {
        let answer = Gate()
        let routes = RoutedTransport(page: [.held(answer, page(["old"]))])
        let list = list(try RecordsHarness(routes: routes))

        let refreshing = list.startRefresh()
        #expect(await eventually { await routes.pages.requests.count == 1 })
        list.forget()
        answer.open()
        await refreshing.value

        #expect(ids(list).isEmpty)
        #expect(list.record(id: "old") == nil)
    }
}
