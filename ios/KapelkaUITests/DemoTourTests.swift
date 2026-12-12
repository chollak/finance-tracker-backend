import XCTest

/// Every screen of Kapelka on the demo at a real person's scale (#948, #955): the main screens, the sheets over them
/// (the record card and its choices, the filters, the plan, the balance check), the screens of «Настройки» and of
/// «Обзор», and the first launch. Shot in the light and the dark theme, with large type and with the largest type of
/// all; on the narrowest iPhone (`KAPELKA_TOUR_NARROW`, a run of its own in CI) in the light theme and with the
/// largest type. What a dozen small records never showed — a day's total of millions, a long bank name, hundreds of
/// rows — is looked at on each PR. Only when asked, as the screenshot suites of KapelkaTests:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/tmp/tour ios/scripts/test.sh -only-testing:KapelkaUITests/DemoTourTests
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/tmp/tour TEST_RUNNER_KAPELKA_TOUR_NARROW=1 KAPELKA_SIMULATOR=<UDID> \
///     ios/scripts/test.sh -only-testing:KapelkaUITests/DemoTourTests
final class DemoTourTests: XCTestCase {
    private var folder: URL?
    /// The narrow iPhone's run: names end in «Narrow».
    private var narrow = false

    private static let largeType = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]
    private static let largestType = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]

    override func setUpWithError() throws {
        let environment = ProcessInfo.processInfo.environment
        folder = environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }
        narrow = environment["KAPELKA_TOUR_NARROW"] != nil
        try XCTSkipIf(folder == nil, "Снимки только по KAPELKA_SCREENSHOTS")
        continueAfterFailure = true
    }

    @MainActor
    func testLight() throws {
        try tour(suffix: narrow ? "Narrow" : "", arguments: [])
    }

    @MainActor
    func testDark() throws {
        try XCTSkipIf(narrow, "На узком iPhone — только светлая и самый крупный шрифт")
        try tour(suffix: "Dark", arguments: ["-uiTestingDark"])
    }

    @MainActor
    func testLargeType() throws {
        try XCTSkipIf(narrow, "На узком iPhone — только светлая и самый крупный шрифт")
        try tour(suffix: "Large", arguments: Self.largeType)
    }

    @MainActor
    func testLargestType() throws {
        try tour(suffix: narrow ? "NarrowXXXL" : "XXXL", arguments: Self.largestType)
    }

    /// The first launch: no session, the sign-in.
    @MainActor
    func testSignIn() throws {
        for (suffix, arguments) in [("", [String]()), ("XXXL", Self.largestType)] {
            let app = XCUIApplication()
            app.launchArguments = arguments
            app.launch()
            sleep(3)
            try shot(app, "Tour00SignIn", (narrow ? "Narrow" : "") + suffix)
            app.swipeUp()
            try shot(app, "Tour00SignInBelow", (narrow ? "Narrow" : "") + suffix)
            app.terminate()
        }
    }

    @MainActor
    private func tour(suffix: String, arguments: [String]) throws {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestingDemo"] + arguments
        app.launch()
        let tabs = app.tabBars.firstMatch
        XCTAssertTrue(tabs.waitForExistence(timeout: 15), "Нет панели вкладок: демо не запустилось")
        let homeRow = app.descendants(matching: .any).matching(label(containing: "Супермаркет")).firstMatch
        XCTAssertTrue(homeRow.waitForExistence(timeout: 15), "Демо-записей нет на главной")

        try home(app, suffix)
        try records(app, tabs, suffix)
        try overview(app, tabs, suffix)
        try capture(app, tabs, suffix)
        try settings(app, tabs, suffix)
        app.terminate()
    }

    // MARK: - Screens

    @MainActor
    private func home(_ app: XCUIApplication, _ suffix: String) throws {
        try shot(app, "Tour01Home", suffix)
        // The accounts under the total, then the balance check of the first
        if tap(app.buttons.matching(label(startingWith: "Всего на")).firstMatch) {
            try shot(app, "Tour01HomeAccounts", suffix)
            if tap(firstHittable(app.buttons.matching(label(containing: "Saderat")))) {
                sleep(1)
                try shot(app, "Tour01HomeBalanceCheck", suffix)
                close(app)
            }
        }
        if tap(app.buttons["Задать план месяца"].firstMatch) {
            sleep(1)
            try shot(app, "Tour01HomePlan", suffix)
            close(app)
        }
        app.swipeUp()
        try shot(app, "Tour02HomeBelow", suffix)

        if tap(app.buttons.matching(label(startingWith: "Проверить")).firstMatch) {
            try shot(app, "Tour03Review", suffix)
            app.swipeUp()
            try shot(app, "Tour03ReviewBelow", suffix)
            back(app)
        }
    }

    @MainActor
    private func records(_ app: XCUIApplication, _ tabs: XCUIElement, _ suffix: String) throws {
        tabs.buttons["Записи"].tap()
        let row = app.buttons.matching(label(containing: "сум")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "Записей нет")
        try shot(app, "Tour04Records", suffix)

        // The filters: each a menu
        for (index, filter) in ["Месяц", "Категория", "Счёт"].enumerated() {
            if tap(app.buttons.matching(label(startingWith: filter)).firstMatch) {
                sleep(1)
                try shot(app, "Tour04RecordsFilter\(index + 1)", suffix)
                dismissMenu(app)
            }
        }

        // The record card of a row on screen, and its choices
        if tap(firstHittable(app.buttons.matching(label(containing: "сум")))) {
            sleep(1)
            try shot(app, "Tour07RecordCard", suffix)
            app.swipeUp()
            try shot(app, "Tour07RecordCardBelow", suffix)
            app.swipeDown()
            for (index, field) in ["Категория", "Счёт", "Дата", "Сумма"].enumerated() {
                let link = app.descendants(matching: .any).matching(label(startingWith: "\(field):")).firstMatch
                if tap(link) {
                    sleep(1)
                    try shot(app, "Tour07RecordCardStep\(index + 1)", suffix)
                    back(app)
                }
            }
            if !tap(app.buttons["Отмена"].firstMatch) { dismiss(app) }
        }

        // The statement check's entry
        if tap(app.buttons["Сверка по выписке"].firstMatch) {
            sleep(1)
            try shot(app, "Tour04Statement", suffix)
            if !back(app) { dismiss(app) }
        }

        for page in 1...3 {
            app.swipeUp()
            app.swipeUp()
            try shot(app, "Tour05Records\(page)", suffix)
        }
        // The day of millions both ways is nine days back: look for it
        for _ in 0..<6 where !app.staticTexts.matching(label(containing: "Ремонт")).firstMatch.exists {
            app.swipeUp()
        }
        try shot(app, "Tour06RecordsMillions", suffix)
    }

    @MainActor
    private func overview(_ app: XCUIApplication, _ tabs: XCUIElement, _ suffix: String) throws {
        tabs.buttons["Обзор"].tap()
        sleep(1)
        try shot(app, "Tour08Overview", suffix)
        for page in 1...4 {
            app.swipeUp()
            sleep(1)
            try shot(app, "Tour09Overview\(page)", suffix)
        }
        if tap(app.buttons.matching(label(containing: "Регулярные платежи")).firstMatch) {
            sleep(1)
            try shot(app, "Tour09Regular", suffix)
            back(app)
        }
        if tap(app.buttons.matching(label(containing: "Спросить Kapelka")).firstMatch) {
            sleep(1)
            try shot(app, "Tour09Ask", suffix)
            dismiss(app)
        }
        // A category of «На что ушло»: up to the top, then down to it
        for _ in 0..<5 { app.swipeDown() }
        for _ in 0..<4 where firstHittable(app.buttons.matching(label(startingWith: "Дом"))) == nil {
            app.swipeUp()
        }
        if tap(firstHittable(app.buttons.matching(label(startingWith: "Дом")))) {
            sleep(1)
            try shot(app, "Tour09Category", suffix)
            app.swipeUp()
            try shot(app, "Tour09CategoryBelow", suffix)
            back(app)
        }
    }

    @MainActor
    private func capture(_ app: XCUIApplication, _ tabs: XCUIElement, _ suffix: String) throws {
        tabs.buttons["Главная"].tap()
        guard tap(app.buttons["Записать трату"].firstMatch) else { return }
        sleep(1)
        try shot(app, "Tour10Capture", suffix)
        let field = app.textFields.firstMatch
        if field.exists {
            field.typeText("Корзинка 245 000, такси 38 000 с карты Saderat")
            try shot(app, "Tour10CaptureTyped", suffix)
        }
        app.swipeDown(velocity: .fast)
        if app.keyboards.firstMatch.exists { app.swipeDown(velocity: .fast) }
        if !tap(app.buttons["Закрыть"].firstMatch) { dismiss(app) }
    }

    @MainActor
    private func settings(_ app: XCUIApplication, _ tabs: XCUIElement, _ suffix: String) throws {
        tabs.buttons["Главная"].tap()
        guard tap(app.buttons["Настройки"].firstMatch) else { return }
        sleep(1)
        try shot(app, "Tour11Settings", suffix)
        for (index, title) in ["Категории", "Счета", "Правила магазинов"].enumerated() {
            let query = app.buttons.matching(label(startingWith: title))
            for _ in 0..<4 where firstHittable(query) == nil {
                app.swipeUp()
            }
            if tap(firstHittable(query)) {
                sleep(1)
                try shot(app, "Tour11Settings\(index + 1)", suffix)
                if title == "Счета", tap(firstHittable(app.buttons.matching(label(containing: "Saderat")))) {
                    sleep(1)
                    try shot(app, "Tour11SettingsAccount", suffix)
                    back(app)
                }
                back(app)
            }
        }
        for page in 1...2 {
            app.swipeUp()
            try shot(app, "Tour12SettingsBelow\(page)", suffix)
        }
    }

    // MARK: - Moves

    private func label(containing text: String) -> NSPredicate {
        NSPredicate(format: "label CONTAINS %@", text)
    }

    private func label(startingWith text: String) -> NSPredicate {
        NSPredicate(format: "label BEGINSWITH %@", text)
    }

    /// Taps the element when it shows within two seconds and can be tapped.
    @discardableResult
    @MainActor
    private func tap(_ element: XCUIElement?) -> Bool {
        guard let element, element.waitForExistence(timeout: 2), element.isHittable else { return false }
        element.tap()
        return true
    }

    @MainActor
    private func firstHittable(_ query: XCUIElementQuery) -> XCUIElement? {
        let count = min(query.count, 12)
        for index in 0..<count where query.element(boundBy: index).isHittable {
            return query.element(boundBy: index)
        }
        return nil
    }

    /// Back on a pushed screen: the first button of the bar.
    @discardableResult
    @MainActor
    private func back(_ app: XCUIApplication) -> Bool {
        let button = app.navigationBars.buttons.firstMatch
        guard button.exists, button.isHittable else { return false }
        button.tap()
        sleep(1)
        return true
    }

    @MainActor
    private func dismiss(_ app: XCUIApplication) {
        app.swipeDown(velocity: .fast)
        sleep(1)
    }

    /// A sheet with «Отмена» closes by it: a swipe down left the plan of the month open over the rest of the tour.
    @MainActor
    private func close(_ app: XCUIApplication) {
        if !tap(app.buttons["Отмена"].firstMatch) { dismiss(app) }
        sleep(1)
    }

    /// A menu closes on a tap outside it, at the top of the screen.
    @MainActor
    private func dismissMenu(_ app: XCUIApplication) {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.04)).tap()
        sleep(1)
    }

    @MainActor
    private func shot(_ app: XCUIApplication, _ name: String, _ suffix: String) throws {
        guard let folder else { return }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try app.screenshot().pngRepresentation.write(to: folder.appending(path: "\(name)\(suffix).png"))
    }
}
