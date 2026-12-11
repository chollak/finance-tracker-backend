import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// «Записи» drawn (#499): the days as Pastel's cards with one row component, the swipe «Удалить» and VoiceOver kept
/// over the system `List`. Screenshots against the boards «История» — 390 pt, light and dark, the usual type and the
/// large — only when asked:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/private/tmp/499-shots ios/scripts/test.sh -only-testing:KapelkaTests/RecordsScreenTests
@MainActor
@Suite("Записи на экране (#499)", .serialized)
struct RecordsScreenTests {
    /// 2026-10-14 12:00 in Tashkent: the boards' «Сегодня, 14 октября».
    private static let now = Date(timeIntervalSince1970: 1_791_961_200)

    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tashkent")!
        return calendar
    }

    /// The board «История»: three days, сумы and dollars, income and expenses.
    private static func boardRecords() -> [CopyRecord] {
        func record(
            _ id: String, _ amount: Int, _ category: String, _ note: String, _ date: String, _ time: String,
            type: Record.Kind = .expense, currency: String = "UZS", account: String = CopyFixtures.card,
            needsReview: Bool = false
        ) -> CopyRecord {
            var record = CopyFixtures.record(
                id, seq: 0, amountMinor: amount, type: type, categoryId: category, needsReview: needsReview,
                description: note, date: date, accountId: account
            )
            record.currency = currency
            record.createdAt = "\(date)T\(time).000Z"
            return record
        }
        return [
            record("r1", 18_640_000, "food", "Супермаркет", "2026-10-14", "08:00:00"),
            record("r2", 2_400_000, "taxi", "Такси", "2026-10-14", "06:00:00", account: "cash"),
            record("r3", 1_250_000_000, "salary", "За сентябрь", "2026-10-13", "09:00:00", type: .income),
            record("r4", 14_500_000, "cafe", "Обед с командой", "2026-10-13", "08:00:00", needsReview: true),
            record("r5", 30_000, "freelance", "Лендинг", "2026-10-13", "07:00:00", type: .income, currency: "USD",
                   account: "usd"),
            record("r6", 3_200_000, "taxi", "Такси домой", "2026-10-13", "06:00:00"),
            record("r7", 6_000_000, "phone", "Мобильная связь", "2026-10-12", "09:00:00"),
            record("r8", 8_500_000, "taxi", "Такси в аэропорт", "2026-10-12", "08:00:00", account: "cash"),
            record("r9", 9_400_000, "food", "Рынок", "2026-10-12", "07:00:00", account: "cash"),
        ]
    }

    /// A day of big sums both ways, dollars in each (#946): its total is longer than the day's title leaves room for.
    private static func longTotalRecords() -> [CopyRecord] {
        func record(_ id: String, _ amount: Int, _ category: String, _ time: String, type: Record.Kind = .expense,
                    currency: String = "UZS", account: String = CopyFixtures.card) -> CopyRecord {
            var record = CopyFixtures.record(
                id, seq: 0, amountMinor: amount, type: type, categoryId: category, needsReview: false,
                description: "Ремонт", date: "2026-10-14", accountId: account
            )
            record.currency = currency
            record.createdAt = "2026-10-14T\(time).000Z"
            return record
        }
        return [
            record("l1", 1_431_748_100, "food", "08:00:00"),
            record("l2", 100, "phone", "07:30:00", currency: "USD", account: "usd"),
            record("l3", 16_629, "freelance", "07:00:00", type: .income, currency: "USD", account: "usd"),
        ] + boardRecords().filter { $0.date != "2026-10-14" }
    }

    private func harness(records: [CopyRecord] = boardRecords()) async throws -> (OfflineHarness, RecordsList) {
        let harness = try OfflineHarness()
        await harness.server.putAccount(CopyFixtures.card, name: "Карта")
        await harness.server.putAccount("cash", name: "Наличные")
        await harness.server.putAccount("usd", name: "Доллары")
        for (id, name, color, type) in [
            ("food", "Продукты", "peach", Record.Kind.expense), ("taxi", "Транспорт", "sky", .expense),
            ("salary", "Зарплата", "mint", .income), ("cafe", "Кафе", "rose", .expense),
            ("freelance", "Фриланс", "lilac", .income), ("phone", "Связь", "lilac", .expense),
        ] {
            await harness.server.putCategory(id, name: name, type: type, color: color)
        }
        for record in records {
            await harness.server.put(record)
        }
        #expect(await harness.sync.sync(.pull) == .synced)
        let now = Self.now
        let list = RecordsList(copy: harness.copy, now: { now }, calendar: calendar)
        await list.reload()
        return (harness, list)
    }

    @Test("строки — кружок категории, «заметка · счёт», сумма без «сум»; день — итог справа")
    func rowsOfTheBoard() async throws {
        let (_, list) = try await harness()

        #expect(list.days.map(\.title) == ["Сегодня, 14 октября", "Вчера, 13 октября", "Понедельник, 12 октября"])
        // Dollars at the copy's rate (12 600 сум), with «≈» — the board's «≈ +16 118 000 сум» at its 12 650
        #expect(list.days.map(\.total?.text) == [
            "\u{2212}210\u{00A0}400\u{00A0}сум",
            "\u{2212}177\u{00A0}000\u{00A0}сум · ≈\u{00A0}+16\u{00A0}280\u{00A0}000\u{00A0}сум",
            "\u{2212}239\u{00A0}000\u{00A0}сум",
        ])
        let first = try #require(list.days.first?.rows.first?.line)
        #expect(first.name == "Продукты")
        #expect(first.caption == "Супермаркет · Карта")
        #expect(first.color == "peach")
        #expect(first.amount == "\u{2212}186\u{00A0}400\u{00A0}сум")
        let dollars = try #require(list.days[1].rows.first { $0.id == "r5" }?.line)
        #expect(dollars.amount == "+300,00\u{00A0}USD")
        #expect(dollars.isIncome)
    }

    @Test("день не сжимается длинным итогом (#946): заголовок дня — строка, а не столбик по букве")
    func longTotalKeepsTheDay() {
        let total = DayTotal(
            text: "≈\u{00A0}\u{2212}14\u{00A0}317\u{00A0}481\u{00A0}сум · ≈\u{00A0}+2\u{00A0}095\u{00A0}202\u{00A0}сум",
            isIncome: false
        )
        for title in ["Среда, 2 декабря", "Воскресенье, 27 сентября"] {
            let day = RecordDay(id: "2026-12-02", title: title, total: total, rows: [])
            for type in [DynamicTypeSize.large, .xxxLarge, .accessibility2, .accessibility5] {
                let host = UIHostingController(rootView: RecordsDayHeader(day: day).environment(\.dynamicTypeSize, type))
                let size = host.sizeThatFits(in: CGSize(width: 326, height: CGFloat.greatestFiniteMagnitude))
                // Squeezed, the day took a line a letter: 16 lines and more; whole, the day and its total take a few
                let line = UIFont.preferredFont(
                    forTextStyle: .subheadline,
                    compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(type))
                ).lineHeight
                #expect(size.height < line * 9, "\(title), \(type): \(size.height) pt, строка \(line) pt")
                #expect(size.width <= 326)
                // One line (#953): «Ср, 2 декабря» and «≈ −14 317 481» side by side at the usual size
                if type == .large {
                    #expect(size.height < line * 1.6, "\(title), \(type): \(size.height) pt — не одна строка")
                }
            }
        }
    }

    @Test("свайп «Удалить» и VoiceOver на месте: строка — одна метка, действие «Удалить» у неё")
    func swipeAndVoiceOver() async throws {
        let (_, list) = try await harness()
        let window = try show(RecordsView(list: list, openSettings: {}), style: .light, type: .large, height: 844)
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(800))

        let elements = AccessibilityTree.elements(in: window)
        let spoken = try #require(list.days.first?.rows.first?.line.spoken)
        let row = try #require(elements.first { $0.accessibilityLabel == spoken })
        #expect(row.accessibilityHint == "Изменить запись")
        #expect(row.accessibilityTraits.contains(.button))
        // On iOS 26 this walk (`_AXSSetAutomationEnabled` + `accessibilityElements`) does not see a swipe's actions on
        // any row — not even on the row from before #499 (PR #505 review), so there it says nothing about the screen.
        // On a phone with iOS 26 «Удалить» through VoiceOver is checked by hand.
        if #available(iOS 27, *) {
            let actions = (row.accessibilityCustomActions ?? []).map(\.name)
            #expect(actions.contains("Удалить"))
        }
    }

    @Test("без сессии над историей — заметка и кнопка входа, без второй строки «Нужно войти»")
    func signedOutNote() async throws {
        let (harness, list) = try await harness()
        try await signOut(harness, list)
        let window = try show(
            RecordsView(list: list, openSettings: {}, signIn: {}), style: .light, type: .large, height: 844
        )
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(800))

        let labels = AccessibilityTree.elements(in: window).compactMap(\.accessibilityLabel)
        #expect(labels.contains { $0.contains(RecordsTab.signInNote) })
        #expect(labels.contains(RecordsTab.signInButton))
        // The note says it: the line over the days does not repeat «Нужно войти · обновлено …» (PR #505 review)
        #expect(!labels.contains { $0.contains(RecordsFailure.signedOut.title) })
    }

    @Test("строка над днями — только о сбое (#817: без «Обновлено только что»), кроме «Нужно войти» под заметкой входа")
    func captionUnderTheNote() {
        let moment = Self.now
        #expect(!RecordsTab.showsCaption(.stale(.signedOut, updatedAt: moment), signInNote: true))
        #expect(RecordsTab.showsCaption(.stale(.signedOut, updatedAt: moment), signInNote: false))
        #expect(RecordsTab.showsCaption(.stale(.later(.noAnswer), updatedAt: moment), signInNote: true))
        #expect(!RecordsTab.showsCaption(.refreshing, signInNote: false))
        #expect(!RecordsTab.showsCaption(.updated(moment), signInNote: false))
        #expect(!RecordsTab.showsCaption(nil, signInNote: false))
    }

    /// The server closed the session (`SessionEndedHistoryTests`): the list is the copy, its line `.stale(.signedOut)`.
    private func signOut(_ harness: OfflineHarness, _ list: RecordsList) async throws {
        harness.settings.signIn(nil, account: nil)
        await list.refresh(pulled: true)
        guard case .stale(.signedOut, _)? = list.status else {
            Issue.record("the line over the days is \(String(describing: list.status)), not «Нужно войти»")
            return
        }
    }

    @Test("снимки: история и главная, светлая и тёмная, обычный и крупный шрифт", .enabled(if: screenshotsFolder != nil))
    func screenshots() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let (harness, list) = try await harness()
        for (name, signIn) in [("History", false), ("HistoryFiltered", false), ("HistorySignedOut", true)] {
            // #817: the month and an account chosen in the pills
            if name == "HistoryFiltered" {
                list.query.month = "2026-10"
                list.query.accountId = list.accountChips.first?.id
                await list.searchSettled()
            } else {
                list.resetQuery()
                await list.searchSettled()
            }
            // Without a session, as on the phone: the copy, the note and the line over the days as they are then
            if signIn {
                try await signOut(harness, list)
            }
            for style in [UIUserInterfaceStyle.light, .dark] {
                let theme = style == .dark ? "Dark" : ""
                let view = RecordsView(
                    list: list, openSettings: {}, signIn: signIn ? {} : nil, openStatement: signIn ? nil : {}
                )
                try await shot(view, style: style, type: .large, height: 844, to: folder.appending(path: "\(name)\(theme).png"))
                try await shot(view, style: style, type: .accessibility2, height: 1_900,
                               to: folder.appending(path: "\(name)\(theme)Large.png"))
            }
        }
        // #946: a day whose total is longer than the room beside its title
        let (_, long) = try await self.harness(records: Self.longTotalRecords())
        for style in [UIUserInterfaceStyle.light, .dark] {
            let theme = style == .dark ? "Dark" : ""
            let view = RecordsView(list: long, openSettings: {}, signIn: nil, openStatement: {})
            try await shot(view, style: style, type: .large, height: 844,
                           to: folder.appending(path: "HistoryLongTotal\(theme).png"))
            try await shot(view, style: style, type: .accessibility2, height: 1_900,
                           to: folder.appending(path: "HistoryLongTotal\(theme)Large.png"))
        }
    }

    // MARK: - Drawing

    private func show<Screen: View>(_ view: Screen, style: UIUserInterfaceStyle, type: DynamicTypeSize, height: CGFloat) throws -> UIWindow {
        AccessibilityTree.enable()
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: height)
        window.overrideUserInterfaceStyle = style
        let screen = TabView(selection: .constant(2)) {
            Color.clear.tabItem { Label("Главная", systemImage: "house") }.tag(0)
            Color.clear.tabItem { Label("Записать", systemImage: "mic") }.tag(1)
            view.tabItem { Label("Записи", systemImage: "list.bullet") }.tag(2)
        }
        .tint(.primary)
        .environment(\.dynamicTypeSize, type)
        window.rootViewController = UIHostingController(rootView: screen)
        window.isHidden = false
        return window
    }

    private func shot<Screen: View>(
        _ view: Screen, style: UIUserInterfaceStyle, type: DynamicTypeSize, height: CGFloat, to file: URL
    ) async throws {
        let window = try show(view, style: style, type: type, height: height)
        try await Task.sleep(for: .milliseconds(800))
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        try #require(image.pngData()).write(to: file)
    }
}

/// What VoiceOver can reach on a screen: the accessibility elements under a view, the way the system walks them.
@MainActor
enum AccessibilityTree {
    /// SwiftUI builds the tree VoiceOver reads only while an assistive technology asks: the tests switch on the
    /// automation mode XCUITest uses (libAccessibility), once.
    private static let automation: Void = {
        guard
            let library = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW),
            let symbol = dlsym(library, "_AXSSetAutomationEnabled")
        else { return }
        typealias Enable = @convention(c) (Int32) -> Void
        unsafeBitCast(symbol, to: Enable.self)(1)
    }()

    /// Before the screen is drawn: the tree is built with it.
    static func enable() {
        automation
    }

    static func elements(in root: UIView) -> [NSObject] {
        var found: [NSObject] = []
        var seen = Set<ObjectIdentifier>()
        walk(root, into: &found, seen: &seen)
        return found
    }

    private static func walk(_ object: NSObject, into found: inout [NSObject], seen: inout Set<ObjectIdentifier>) {
        guard seen.insert(ObjectIdentifier(object)).inserted else { return }
        if object.isAccessibilityElement {
            found.append(object)
        }
        if let elements = object.accessibilityElements as? [NSObject] {
            for element in elements {
                walk(element, into: &found, seen: &seen)
            }
        } else {
            let count = object.accessibilityElementCount()
            if count != NSNotFound, count > 0 {
                for index in 0..<count {
                    if let element = object.accessibilityElement(at: index) as? NSObject {
                        walk(element, into: &found, seen: &seen)
                    }
                }
            }
        }
        if let view = object as? UIView {
            for subview in view.subviews {
                walk(subview, into: &found, seen: &seen)
            }
        }
    }
}
