import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// Screenshots of «Сверка по выписке» to hold against the boards (`design/index.md`, #627): 390 pt, light and dark, the
/// data of the boards. They run only when asked:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/628-shots ios/scripts/test.sh -only-testing:KapelkaTests/StatementScreenshotTests
@MainActor
@Suite("Снимки сверки по выписке", .enabled(if: screenshotsFolder != nil))
struct StatementScreenshotTests {
    nonisolated private static func account(_ id: String, _ name: String, balance: Int, opened: String = "2026-10-01") -> AccountBalance {
        AccountBalance(
            account: CopyAccount(id: id, name: name, kind: id == "cash" ? "cash" : "card", currency: "UZS",
                                 openingBalanceMinor: 0, openingDate: opened, openingAt: nil, isHidden: false,
                                 sortOrder: 0, seq: 1),
            balanceMinor: balance
        )
    }

    nonisolated private static func category(_ id: String, _ name: String, _ color: String, _ order: Int,
                                             type: Record.Kind = .expense) -> CopyCategory {
        CopyCategory(id: id, type: type, name: name, color: color, isHidden: false, isOther: id == "other",
                     sortOrder: order, presetKey: nil, seq: 1)
    }

    nonisolated private static let book = StatementBook(
        accounts: [account("card", "Карта TBC", balance: 241_800_000), account("uzcard", "Uzcard", balance: 61_250_000),
                   account("humo", "Humo", balance: 8_800_000), account("cash", "Наличные", balance: 125_000_000),
                   account("deposit", "Вклад", balance: 400_000_000)],
        categories: [
            category("food", "Продукты", "peach", 0), category("cafe", "Кафе", "rose", 1),
            category("taxi", "Транспорт", "sky", 2), category("home", "Дом", "sand", 3),
            category("phone", "Связь", "lilac", 4), category("health", "Здоровье", "mint", 5),
            category("shop", "Покупки", "butter", 6), category("other", "Другое", "mist", 7),
            category("salary", "Зарплата", "mint", 0, type: .income), category("gift", "Подарки", "rose", 1, type: .income),
        ]
    )

    private typealias B = StatementBodies

    nonisolated private static func op(_ id: String, _ merchant: String, _ amount: Int, card: String = "4821", source: String = "tbc",
                           credit: Bool = false, kind: String = "purchase", at: String) -> String {
        B.operation(id, card: card, source: source, amount: amount, direction: credit ? "credit" : "debit", kind: kind,
                    merchant: merchant, at: at)
    }

    nonisolated private static let review: String = {
        let new = [
            B.newItem(op("tbc:1", "Korzinka Chilonzor", 18_640_000, at: "2026-11-21T19:10:00+05:00"),
                      category: B.category("food", "Продукты")),
            B.newItem(op("tbc:2", "Evos Mustaqillik", 6_400_000, at: "2026-11-22T13:40:00+05:00"),
                      category: B.category("cafe", "Кафе", color: "rose", sure: false)),
            B.newItem(op("payme:a:1", "Yandex Go", 2_750_000, card: "0937", source: "payme", at: "2026-11-25T09:15:00+05:00"),
                      account: "uzcard", category: B.category("taxi", "Транспорт", color: "sky")),
        ] + (4...9).map { index in
            B.newItem(op("tbc:n\(index)", "Shop \(index)", 1_000_000, at: "2026-11-27T10:00:00+05:00"),
                      category: B.category("shop", "Покупки", color: "butter"))
        }
        let ask = [
            // The board's hint: «Другое», dashed until tapped (#639)
            B.askItem(op("tbc:20", "Перевод на ····5512", 50_000_000, kind: "card_transfer", at: "2026-11-24T18:12:00+05:00"),
                      reason: "card_transfer", category: B.category("other", "Другое", color: "mist", sure: false)),
            B.askItem(op("tbc:21", "OOO ALFA TRADE", 4_000_000, at: "2026-11-28T12:00:00+05:00"), reason: "no_category"),
            B.askItem(op("tbc:22", "Перевод с ····3390", 120_000_000, credit: true, kind: "card_transfer",
                         at: "2026-11-30T11:27:00+05:00"), reason: "card_transfer"),
        ]
        let transfer = [
            B.transferItem([op("tbc:30", "", 50_000_000, kind: "own_transfer", at: "2026-11-26T10:02:00+05:00")],
                           from: "card", to: "uzcard", amount: 50_000_000),
            B.transferItem([op("tbc:31", "", 40_000_000, credit: true, kind: "deposit_transfer", at: "2026-12-01T09:30:00+05:00")],
                           from: "deposit", to: "card", amount: 40_000_000, reason: "deposit", at: "2026-12-01T09:30:00+05:00"),
        ]
        let already = (0..<3).map { index in
            #"{"operation":\#(op("tbc:a\(index)", "Apple Pay \(index)", 2_000_000, at: "2026-11-19T10:00:00+05:00")),"accountId":"card","match":{"kind":"record","id":"r\#(index)","source":"apple_pay","by":"time"}}"#
        }
        let skip = [#"{"operation":\#(op("tbc:s1", "Uber", 3_000_000, at: "2026-12-02T10:00:00+05:00")),"reason":"pending"}"#]
        let summary = """
            {"operations":81,"from":"2026-11-18","to":"2026-12-02",\
            "already":{"count":61,"rows":61,"debitMinor":641200000,"creditMinor":0,"sources":["apple_pay","telegram","miniapp"]},\
            "new":{"count":9,"debitMinor":128400000,"creditMinor":0},\
            "transfer":{"count":2,"debitMinor":90000000,"creditMinor":0},\
            "ask":{"count":3,"debitMinor":54000000,"creditMinor":120000000},\
            "skip":{"count":5,"debitMinor":0,"creditMinor":0}}
            """
        return B.review(already: already, new: new, transfer: transfer, ask: ask, skip: skip, summary: summary)
    }()

    private func flow(_ replies: [FakeTransport.Reply], book: StatementBook = Self.book) -> StatementFlow {
        let settings = TestSettings()
        let suite = "statement-shots-\(UUID().uuidString)"
        let memory = StatementCardMemory(defaults: UserDefaults(suiteName: suite)!)
        memory.remember(["4821": "card", "0937": "uzcard"])
        return StatementFlow(
            client: StatementClient(configuration: { settings.recordsAccess }, transport: FakeTransport(replies)),
            memory: memory,
            loadBook: { book },
            synced: {}
        )
    }

    private func files(book: StatementBook = Self.book) async throws -> StatementFlow {
        let tbc = (0..<52).map { Self.op("tbc:f\($0)", "Shop", 1_000_000, at: $0 < 26 ? "2026-11-18T10:00:00+05:00" : "2026-12-02T10:00:00+05:00") }
        let payme = (0..<41).map { index in
            Self.op("payme:f\(index):1", "Shop", 1_000_000, card: index < 12 ? "4821" : index < 30 ? "0937" : "7710",
                    source: "payme", at: "2026-11-20T10:00:00+05:00")
        }
        let flow = flow([.http(200, body: B.parsed(tbc)), .http(200, body: B.parsed(source: "payme", payme)),
                         .http(200, body: Self.review), .http(200, body: B.committed())], book: book)
        await flow.load()
        let folder = FileManager.default.temporaryDirectory
        let urls = ["Statement_TBC_446613******4821_18.11.2026-02.12.2026.xlsx", "18.11.2026-02.12.2026.xlsx"]
            .map { folder.appending(path: $0) }
        for url in urls { try Data("PK".utf8).write(to: url) }
        await flow.add(urls)
        return flow
    }

    @Test("файлы, проверка, вопросы, готово — светлая и тёмная")
    func screens() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

        let start = try await files()
        let reviewed = try await files()
        reviewed.choose("humo", for: "7710")
        await reviewed.startReview()
        let review = try #require(reviewed.review)
        let done = StatementFlow.Done(committed: {
            var committed = StatementCommitted()
            committed.expense = .init(count: 11, amountMinor: 182_400_000)
            committed.moves = .init(count: 3, amountMinor: 210_000_000)
            committed.accounts = Self.book.accounts.map {
                StatementCommitted.Account(id: $0.id, name: $0.account.name, balanceMinor: $0.balanceMinor)
            }
            return committed
        }(), takenOtherwise: 0)
        // #976: an old adjustment written after operations written now, and a question left without an answer
        let guarded = StatementFlow.Done(committed: {
            var committed = done.committed
            committed.accounts = committed.accounts.enumerated().map { index, account in
                index == 1 ? StatementCommitted.Account(
                    id: account.id, name: account.name, balanceMinor: account.balanceMinor,
                    earlierAdjustments: [.init(id: "adj", date: "2026-11-20", amountMinor: -1_250_000)]
                ) : account
            }
            return committed
        }(), takenOtherwise: 0, unanswered: [Self.book.accounts[0].id: 1])
        let transferAsk = review.ask[0]
        let incomeAsk = review.ask[2]

        let screens: [(String, CGFloat, AnyView)] = [
            ("StatementFiles", 844, AnyView(StatementFilesScreen(flow: start, close: {}))),
            ("StatementReview", 844, AnyView(StatementReviewScreen(flow: reviewed, review: review, close: {}))),
            ("StatementReviewEnd", 1_500, AnyView(StatementReviewScreen(flow: reviewed, review: review, close: {}))),
            ("StatementQuestion", 844, AnyView(StatementQuestionSheet(
                question: .ask(transferAsk, answer: nil),
                book: Self.book, done: { _ in }, close: {}))),
            ("StatementQuestionIncome", 844, AnyView(StatementQuestionSheet(
                question: .ask(incomeAsk, answer: .move(otherAccountId: "cash")), book: Self.book, done: { _ in }, close: {}))),
            // #643: «Не записывать» chosen, «Снять ответ» under «Готово»; a new row with the same choice
            ("StatementQuestionSkip", 844, AnyView(StatementQuestionSheet(
                question: .ask(transferAsk, answer: .skip), book: Self.book, done: { _ in }, close: {}))),
            ("StatementQuestionNew", 844, AnyView(StatementQuestionSheet(
                question: .new(review.new[1], categoryId: nil, skipped: false), book: Self.book, done: { _ in }, close: {}))),
            ("StatementDone", 844, AnyView(StatementDoneScreen(
                done: done, subtitle: "Выписка TBC и Payme · 18 ноя – 2 дек", firstDay: "2026-11-18", book: Self.book,
                checks: BalanceChecks(adjuster: BalanceAdjuster(
                    adjust: { _, _ throws(BalanceFailure) in throw .refused }, undo: { _ in })), close: {}))),
            ("StatementDoneGuard", 1_100, AnyView(StatementDoneScreen(
                done: guarded, subtitle: "Выписка TBC и Payme · 18 ноя – 2 дек", firstDay: "2026-11-18", book: Self.book,
                checks: BalanceChecks(adjuster: BalanceAdjuster(
                    adjust: { _, _ throws(BalanceFailure) in throw .refused }, undo: { _ in })), close: {}))),
        ]
        for (name, height, view) in screens {
            for style in [UIUserInterfaceStyle.light, .dark] {
                try await shot(view, style: style, height: height,
                               to: folder.appending(path: "\(name)\(style == .dark ? "Dark" : "").png"))
            }
        }

        // #639: the first run, the copy without accounts — the line over the button says why no card has one; and the
        // screens it changed in an accessibility size
        let noAccounts = try await files(book: StatementBook())
        let large: [(String, CGFloat, AnyView)] = [
            ("StatementFilesNoAccounts", 844, AnyView(StatementFilesScreen(flow: noAccounts, close: {}))),
            ("StatementFilesLarge", 1_600, AnyView(StatementFilesScreen(flow: start, close: {}))),
            ("StatementQuestionLarge", 1_800, AnyView(StatementQuestionSheet(
                question: .ask(transferAsk, answer: nil), book: Self.book, done: { _ in }, close: {}))),
            ("StatementFilesNoAccountsLarge", 1_600, AnyView(StatementFilesScreen(flow: noAccounts, close: {}))),
        ]
        for (name, height, view) in large {
            for style in [UIUserInterfaceStyle.light, .dark] {
                try await shot(view, style: style, height: height, type: name.hasSuffix("Large") ? .accessibility2 : .large,
                               to: folder.appending(path: "\(name)\(style == .dark ? "Dark" : "").png"))
            }
        }
    }

    /// A bank's receipt shared to Kapelka (#629): a transfer to someone's card, and a purchase that is an Apple Pay
    /// payment Wallet gave without an amount.
    @Test("чек банка: карта «Не моя», оплата Apple Pay с суммой 0, готово — светлая и тёмная")
    func receiptScreens() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let settings = TestSettings()
        let suite = "receipt-shots-\(UUID().uuidString)"
        let memory = StatementCardMemory(defaults: UserDefaults(suiteName: suite)!)
        memory.remember(["4821": "card"])
        let debit = Self.op("receipt:alif:1", "Пётр П.", 80_000_000, source: "receipt", kind: "card_transfer", at: "2026-12-03T18:40:00+05:00")
        let credit = Self.op("receipt:alif:1:to", "Иван И.", 80_000_000, card: "3333", source: "receipt", credit: true,
                             kind: "card_transfer", at: "2026-12-03T18:40:00+05:00")
        let purchase = Self.op("receipt:uzum:1", "DEMO SERVICE TASHKENT", 250_000, source: "receipt", at: "2026-12-03T09:15:04+05:00")
        let zero = Capture(clientId: UUID(), text: "", capturedAt: Date(timeIntervalSince1970: 1_796_271_310), timeZoneIdentifier: "Asia/Tashkent",
                           payment: Payment(walletAmount: "0,00 UZS", amount: nil, currency: nil, merchant: "DEMO SERVICE", card: "Visa"))
        let review = B.review(
            new: [B.newItem(purchase, category: B.category("other", "Другое", color: "mist"))],
            ask: [B.askItem(debit, reason: "card_transfer")],
            summary: #"{"operations":2,"from":"2026-12-03","to":"2026-12-03","new":{"count":1,"debitMinor":250000,"creditMinor":0},"ask":{"count":1,"debitMinor":80000000,"creditMinor":0}}"#
        )
        let flow = StatementFlow(
            client: StatementClient(configuration: { settings.recordsAccess }, transport: FakeTransport([
                .http(200, body: B.parsed(source: "receipt", [debit, credit])),
                .http(200, body: B.parsed(source: "receipt", [purchase])),
                .http(200, body: review),
            ])),
            memory: memory, loadBook: { Self.book }, synced: {},
            receipts: ReceiptQueue(
                match: { operation, _ in operation.kind == "purchase" ? .zeroAmount(zero) : nil },
                readFile: { _ in "text" }
            )
        )
        await flow.load()
        let urls = ["Alif.jpg", "446613******4821_03.12.2026_09.15.04_uzum.pdf"].map { FileManager.default.temporaryDirectory.appending(path: $0) }
        for url in urls { try Data("x".utf8).write(to: url) }
        await flow.add(urls)
        flow.markNotMine("3333")
        let files = AnyView(StatementFilesScreen(flow: flow, close: {}))
        for style in [UIUserInterfaceStyle.light, .dark] {
            try await shot(files, style: style, height: 844, to: folder.appending(path: "ReceiptFiles\(style == .dark ? "Dark" : "").png"))
        }
        await flow.startReview()
        let reviewed = try #require(flow.review)
        let done = StatementFlow.Done(committed: StatementCommitted(), takenOtherwise: 0, filled: [zero])
        let screens: [(String, AnyView)] = [
            ("ReceiptReview", AnyView(StatementReviewScreen(flow: flow, review: reviewed, close: {}))),
            ("ReceiptDone", AnyView(StatementDoneScreen(done: done, subtitle: "Чек банка · 3 дек", firstDay: "2026-12-03", book: Self.book,
                                                        close: {}))),
        ]
        for (name, view) in screens {
            for style in [UIUserInterfaceStyle.light, .dark] {
                try await shot(view, style: style, height: 844, to: folder.appending(path: "\(name)\(style == .dark ? "Dark" : "").png"))
            }
        }
    }

    private func shot(_ view: AnyView, style: UIUserInterfaceStyle, height: CGFloat, type: DynamicTypeSize = .large,
                      to file: URL) async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: height)
        window.overrideUserInterfaceStyle = style
        window.rootViewController = UIHostingController(rootView: view.tint(.primary).environment(\.dynamicTypeSize, type))
        window.isHidden = false
        try await Task.sleep(for: .milliseconds(800))
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        try #require(image.pngData()).write(to: file)
    }
}
