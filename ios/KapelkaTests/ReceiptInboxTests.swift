import Foundation
import Testing
@testable import Kapelka

/// A file shared by «Открыть в Kapelka» (#629): iOS copies it into `Documents/Inbox`, and the copy — names and cards —
/// goes whatever happens to it; and the flow's answers to what changes under it. Made-up files only.
@MainActor
@Suite("Чек банка: копии «Открыть в Kapelka» и края сверки")
struct ReceiptInboxTests {
    private final class Folder {
        let root = FileManager.default.temporaryDirectory.appending(path: "629-inbox-\(UUID().uuidString)")
        var inbox: SharedInbox { SharedInbox(directory: root.appending(path: "Documents/Inbox")) }

        init() throws {
            try FileManager.default.createDirectory(at: inbox.directory, withIntermediateDirectories: true)
        }

        func shared(_ name: String, _ contents: String = "%PDF") throws -> URL {
            let url = inbox.directory.appending(path: name)
            try Data(contents.utf8).write(to: url)
            return url
        }

        func outside(_ name: String) throws -> URL {
            let url = root.appending(path: name)
            try Data("PK".utf8).write(to: url)
            return url
        }

        deinit { try? FileManager.default.removeItem(at: root) }
    }

    private struct Unreadable: Error {}

    nonisolated private static let book = StatementBook(
        accounts: [AccountBalance(account: CopyAccount(id: "tbc", name: "Карта TBC", kind: "card", currency: "UZS",
                                                       openingBalanceMinor: 0, openingDate: "2026-10-01", openingAt: nil,
                                                       isHidden: false, sortOrder: 0, seq: 1),
                                  balanceMinor: 0)],
        categories: []
    )

    private func memory() throws -> (StatementCardMemory, () -> Void) {
        let suite = "receipt-inbox-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        return (StatementCardMemory(defaults: defaults), { defaults.removePersistentDomain(forName: suite) })
    }

    private func flow(_ replies: [FakeTransport.Reply], memory: StatementCardMemory, receipts: ReceiptQueue,
                      inbox: SharedInbox) -> (StatementFlow, FakeTransport) {
        let transport = FakeTransport(replies)
        let settings = TestSettings()
        let flow = StatementFlow(
            client: StatementClient(configuration: { settings.recordsAccess }, transport: transport),
            memory: memory, loadBook: { Self.book }, synced: {}, receipts: receipts, inbox: inbox
        )
        return (flow, transport)
    }

    private static func exists(_ url: URL) -> Bool {
        FileManager.default.fileExists(atPath: url.path(percentEncoded: false))
    }

    // MARK: - The copies

    @Test("копия уходит при любом исходе: чек прочитан, чек не прочитан, выписка xlsx; файл из «Файлов» остаётся")
    func copiesGo() async throws {
        let folder = try Folder()
        let (memory, clean) = try memory()
        defer { clean() }
        let purchase = StatementBodies.operation("receipt:uzum:1", card: "0455", source: "receipt")
        let (flow, _) = flow([
            .http(200, body: StatementBodies.parsed(source: "receipt", [purchase])),
            .http(200, body: StatementBodies.parsed([StatementBodies.operation("tbc:1")])),
            .http(200, body: StatementBodies.parsed([StatementBodies.operation("tbc:2")])),
        ], memory: memory, receipts: ReceiptQueue(readFile: { url in
            guard !url.lastPathComponent.hasPrefix("broken") else { throw Unreadable() }
            return "Uzum"
        }), inbox: folder.inbox)

        let read = try folder.shared("receipt.pdf")
        let broken = try folder.shared("broken.pdf")
        let statement = try folder.shared("Statement.xlsx", "PK")
        let picked = try folder.outside("Statement.xlsx")
        await flow.add([read, broken, statement, picked])

        #expect(flow.files.count == 4)
        #expect(flow.files[1].state == .failed(ReceiptReadFailure.unreadable.message))
        #expect(!Self.exists(read))
        #expect(!Self.exists(broken))
        #expect(!Self.exists(statement))
        #expect(Self.exists(picked))
    }

    @Test("копия уходит и тогда, когда сервер её не прочитал")
    func copyGoesOnServerFailure() async throws {
        let folder = try Folder()
        let (memory, clean) = try memory()
        defer { clean() }
        let (flow, _) = flow([.failure(.notConnectedToInternet)], memory: memory, receipts: ReceiptQueue(), inbox: folder.inbox)
        let statement = try folder.shared("Statement.xlsx", "PK")
        await flow.add([statement])
        #expect(!Self.exists(statement))
    }

    @Test("при запуске уходят старые копии, свежую (iOS кладёт её перед запуском) — нет; чужая папка не трогается")
    func sweep() throws {
        let folder = try Folder()
        let fresh = try folder.shared("fresh.pdf")
        let picked = try folder.outside("old.pdf")
        folder.inbox.sweep()
        #expect(Self.exists(fresh))
        // Everything in the folder goes a grace later; a file elsewhere never
        folder.inbox.sweep(now: Date().addingTimeInterval(SharedInbox.launchGrace + 1))
        #expect(!Self.exists(fresh))
        #expect(Self.exists(picked))
        // No folder yet — nothing to do
        SharedInbox(directory: folder.root.appending(path: "none")).sweep()
    }

    @Test("старый файл, только что скопированный в Inbox (даты копия берёт у исходного), при запуске остаётся")
    func sweepKeepsAnOldFileJustCopied() throws {
        let folder = try Folder()
        let original = try folder.outside("week-old.pdf")
        let weekAgo = Date().addingTimeInterval(-7 * 24 * 3600)
        try FileManager.default.setAttributes([.modificationDate: weekAgo, .creationDate: weekAgo],
                                              ofItemAtPath: original.path(percentEncoded: false))
        let copy = folder.inbox.directory.appending(path: "week-old.pdf")
        try FileManager.default.copyItem(at: original, to: copy)
        let values = try copy.resourceValues(forKeys: [.creationDateKey])
        #expect(try #require(values.creationDate) < Date().addingTimeInterval(-3600))
        folder.inbox.sweep()
        #expect(Self.exists(copy))
    }

    @Test("время попадания в папку неизвестно — файл при запуске не трогается")
    func sweepKeepsWithoutAddedDate() throws {
        let folder = try Folder()
        let copy = try folder.shared("unknown.pdf")
        folder.inbox.sweep(now: Date().addingTimeInterval(SharedInbox.launchGrace + 1), added: { _ in nil })
        #expect(Self.exists(copy))
        folder.inbox.sweep(now: Date().addingTimeInterval(SharedInbox.launchGrace + 1),
                           added: { _ in Date().addingTimeInterval(-3600) })
        #expect(!Self.exists(copy))
    }

    @Test("время попадания неизвестно — считается от запуска, который встретил копию первым (#647)")
    func sweepCountsFromFirstSeen() throws {
        let folder = try Folder()
        let inbox = SharedInbox(directory: folder.inbox.directory, firstSeen: InboxFirstSeen(defaults: nil))
        let copy = try folder.shared("unknown.pdf")
        let first = Date()
        inbox.sweep(now: first, added: { _ in nil })
        #expect(Self.exists(copy))
        inbox.sweep(now: first.addingTimeInterval(SharedInbox.launchGrace - 1), added: { _ in nil })
        #expect(Self.exists(copy))
        inbox.sweep(now: first.addingTimeInterval(SharedInbox.launchGrace + 1), added: { _ in nil })
        #expect(!Self.exists(copy))
    }

    @Test("копия — только файл прямо в папке Inbox приложения")
    func containsOnlyItsOwn() throws {
        let folder = try Folder()
        let inbox = folder.inbox
        #expect(inbox.contains(inbox.directory.appending(path: "a.pdf")))
        #expect(!inbox.contains(folder.root.appending(path: "a.pdf")))
        #expect(!inbox.contains(inbox.directory.appending(path: "nested/a.pdf")))
        #expect(!inbox.contains(URL(string: "https://example.com/Documents/Inbox/a.pdf")!))
    }

    // MARK: - The flow

    @Test("после «Готово» новый файл начинает новую сверку, до него — входит в эту")
    func doneTakesNoFiles() async throws {
        let folder = try Folder()
        let (memory, clean) = try memory()
        defer { clean() }
        memory.remember(["4821": "tbc"])
        let operation = StatementBodies.operation("tbc:1")
        let (flow, _) = flow([
            .http(200, body: StatementBodies.parsed([operation])),
            .http(200, body: StatementBodies.review(
                new: [StatementBodies.newItem(operation, account: "tbc", category: StatementBodies.category("other", "Другое"))],
                summary: #"{"operations":1,"from":"2026-11-21","to":"2026-11-21"}"#
            )),
            .http(200, body: StatementBodies.committed()),
        ], memory: memory, receipts: ReceiptQueue(), inbox: folder.inbox)
        #expect(flow.takesFiles)
        await flow.load()
        await flow.add([try folder.outside("Statement.xlsx")])
        await flow.startReview()
        #expect(flow.takesFiles)
        await flow.commit()
        #expect(flow.step == .done)
        #expect(!flow.takesFiles)
    }

    @Test("«Чек из фото» без данных — строка «Не открыл фото», её можно убрать")
    func photoNotLoaded() async throws {
        let (memory, clean) = try memory()
        defer { clean() }
        let folder = try Folder()
        let (flow, transport) = flow([], memory: memory, receipts: ReceiptQueue(), inbox: folder.inbox)
        await flow.addPicture(nil, name: "Фото чека")
        let file = try #require(flow.files.first)
        #expect(file.state == .failed(StatementFlow.photoNotLoaded))
        #expect(file.isReceipt)
        #expect(!flow.canRetry(file))
        flow.remove(file.id)
        #expect(flow.files.isEmpty)
        #expect(await transport.requests.isEmpty)
    }

    @Test("оплата изменилась до «Записать»: операция снова в списке, запись ждёт; второе «Записать» пишет её, сумму не кладёт дважды")
    func paymentChanged() async throws {
        let folder = try Folder()
        let (memory, clean) = try memory()
        defer { clean() }
        memory.remember(["0455": "tbc"])
        let first = StatementBodies.operation("receipt:uzum:1", card: "0455", source: "receipt", amount: 250_000)
        let second = StatementBodies.operation("receipt:uzum:2", card: "0455", source: "receipt", amount: 100_000)
        let other = StatementBodies.category("other", "Другое")
        let zeroA = Capture(clientId: UUID(), text: "", capturedAt: Date(), timeZoneIdentifier: "Asia/Tashkent",
                            payment: Payment(walletAmount: "0", amount: nil, currency: nil, merchant: nil, card: nil))
        let zeroB = Capture(clientId: UUID(), text: "", capturedAt: Date(), timeZoneIdentifier: "Asia/Tashkent",
                            payment: Payment(walletAmount: "0", amount: nil, currency: nil, merchant: nil, card: nil))
        let fills = Fills()
        let (flow, transport) = flow([
            .http(200, body: StatementBodies.parsed(source: "receipt", [first, second])),
            .http(200, body: StatementBodies.review(
                new: [StatementBodies.newItem(first, account: "tbc", category: other),
                      StatementBodies.newItem(second, account: "tbc", category: other)],
                summary: #"{"operations":2,"from":"2026-11-21","to":"2026-11-21"}"#
            )),
            .http(200, body: StatementBodies.committed()),
        ], memory: memory, receipts: ReceiptQueue(
            match: { operation, _ in operation.externalId == "receipt:uzum:1" ? .zeroAmount(zeroA) : .zeroAmount(zeroB) },
            // The second payment was sent meanwhile: no longer one without an amount
            fill: { clientId, _ in fills.add(clientId); return clientId == zeroA.clientId },
            readFile: { _ in "Uzum" }
        ), inbox: folder.inbox)
        await flow.load()
        await flow.add([try folder.outside("receipt.pdf")])
        await flow.startReview()
        #expect(flow.body.isEmpty)

        await flow.commit()
        #expect(flow.step == .review)
        #expect(flow.problem == StatementFlow.paymentChanged)
        #expect(flow.covered == ["receipt:uzum:1"])
        #expect(flow.body.count == 1)
        #expect(flow.actionCount == 1)
        #expect(await transport.requests.last?.url?.path() == "/api/statements/review")

        await flow.commit()
        #expect(flow.step == .done)
        #expect(fills.value == [zeroA.clientId, zeroB.clientId])
        #expect(flow.done?.filled.map(\.clientId) == [zeroA.clientId])
        #expect(await transport.requests.last?.url?.path() == "/api/statements/commit")
    }

    private final class Fills: @unchecked Sendable {
        private let lock = NSLock()
        private var ids: [UUID] = []
        var value: [UUID] { lock.withLock { ids } }
        func add(_ id: UUID) { lock.withLock { ids.append(id) } }
    }
}
