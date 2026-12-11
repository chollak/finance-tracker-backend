import XCTest

/// Every main screen of Kapelka on the demo at a real person's scale (#948), shot in the light and the dark theme and
/// with large type: what a dozen small records never showed — a day's total of millions, a long bank name, hundreds of
/// rows — is looked at on each PR. Only when asked, as the screenshot suites of KapelkaTests:
///
///   TEST_RUNNER_KAPELKA_SCREENSHOTS=/tmp/tour ios/scripts/test.sh -only-testing:KapelkaUITests/DemoTourTests
final class DemoTourTests: XCTestCase {
    private var folder: URL?

    override func setUpWithError() throws {
        folder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }
        try XCTSkipIf(folder == nil, "Снимки только по KAPELKA_SCREENSHOTS")
        continueAfterFailure = true
    }

    @MainActor
    func testLight() throws {
        try tour(suffix: "", arguments: [])
    }

    @MainActor
    func testDark() throws {
        try tour(suffix: "Dark", arguments: ["-uiTestingDark"])
    }

    @MainActor
    func testLargeType() throws {
        try tour(suffix: "Large", arguments: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])
    }

    @MainActor
    private func tour(suffix: String, arguments: [String]) throws {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestingDemo"] + arguments
        app.launch()
        let tabs = app.tabBars.firstMatch
        XCTAssertTrue(tabs.waitForExistence(timeout: 15), "Нет панели вкладок: демо не запустилось")
        let homeRow = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Супермаркет")).firstMatch
        XCTAssertTrue(homeRow.waitForExistence(timeout: 15), "Демо-записей нет на главной")

        try shot(app, "Tour01Home", suffix)
        app.swipeUp()
        try shot(app, "Tour02HomeBelow", suffix)

        let review = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Проверить")).firstMatch
        if review.waitForExistence(timeout: 3) {
            review.tap()
            try shot(app, "Tour03Review", suffix)
            app.navigationBars.buttons.firstMatch.tap()
        }

        tabs.buttons["Записи"].tap()
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "сум")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "Записей нет")
        try shot(app, "Tour04Records", suffix)
        for page in 1...3 {
            app.swipeUp()
            app.swipeUp()
            try shot(app, "Tour05Records\(page)", suffix)
        }
        // The day of millions both ways is nine days back: look for it
        for _ in 0..<6 where !app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Ремонт")).firstMatch.exists {
            app.swipeUp()
        }
        try shot(app, "Tour06RecordsMillions", suffix)
        let first = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "сум")).firstMatch
        if first.exists, first.isHittable {
            first.tap()
            try shot(app, "Tour07RecordCard", suffix)
            app.swipeDown(velocity: .fast)
        }

        tabs.buttons["Обзор"].tap()
        sleep(1)
        try shot(app, "Tour08Overview", suffix)
        for page in 1...3 {
            app.swipeUp()
            try shot(app, "Tour09Overview\(page)", suffix)
        }

        tabs.buttons["Главная"].tap()
        let write = app.buttons["Записать трату"].firstMatch
        if write.waitForExistence(timeout: 5) {
            write.tap()
            sleep(1)
            try shot(app, "Tour10Capture", suffix)
            app.swipeDown(velocity: .fast)
            if app.keyboards.firstMatch.exists { app.swipeDown(velocity: .fast) }
        }

        let gear = app.buttons["Настройки"].firstMatch
        if gear.waitForExistence(timeout: 5) {
            gear.tap()
            sleep(1)
            try shot(app, "Tour11Settings", suffix)
            app.swipeUp()
            try shot(app, "Tour12SettingsBelow", suffix)
        }
        app.terminate()
    }

    @MainActor
    private func shot(_ app: XCUIApplication, _ name: String, _ suffix: String) throws {
        guard let folder else { return }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try app.screenshot().pngRepresentation.write(to: folder.appending(path: "\(name)\(suffix).png"))
    }
}
