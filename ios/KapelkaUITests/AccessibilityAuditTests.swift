import XCTest

/// Apple's accessibility audit (`performAccessibilityAudit`, iOS 17) over the main screens of Kapelka (#843): «Главная»,
/// «Записи», «Обзор», the sheet «Записать» and the settings. The app runs on its demo (`-uiTestingDemo`): no server,
/// signed in, four months of records at a real person's scale (`DemoCopy`, #948). What the audit finds fails the test with the element and the kind of
/// issue; what is the system's and not ours is left out in `ignored`, each with its reason.
final class AccessibilityAuditTests: XCTestCase {
    @MainActor
    func testMainScreens() throws {
        continueAfterFailure = true
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestingDemo"]
        app.launch()
        let tabs = app.tabBars.firstMatch
        XCTAssertTrue(tabs.waitForExistence(timeout: 15), "Нет панели вкладок: демо не запустилось")

        // «Главная»: the demo's records come a moment after the first frame
        // The row's caption is «Супермаркет · Карта» since #888, as in «Записи»
        let homeRow = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Супермаркет")).firstMatch
        XCTAssertTrue(homeRow.waitForExistence(timeout: 10), "Демо-записей нет на главной")
        try audit(app, "Главная")

        tabs.buttons["Записи"].tap()
        // A row is one button: «Продукты, Супермаркет · Карта, −186 400 сум»
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Супермаркет")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "Записей нет")
        try audit(app, "Записи")

        tabs.buttons["Обзор"].tap()
        XCTAssertTrue(app.navigationBars["Обзор"].waitForExistence(timeout: 10) || app.staticTexts["Обзор"].exists)
        try audit(app, "Обзор")

        tabs.buttons["Главная"].tap()
        app.buttons["Записать трату"].firstMatch.tap()
        let field = app.textFields.firstMatch.exists ? app.textFields.firstMatch : app.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "Лист «Записать» не открылся")
        try audit(app, "Записать")
        app.swipeDown(velocity: .fast)
        if app.keyboards.firstMatch.exists { app.swipeDown(velocity: .fast) }

        let gear = app.buttons["Настройки"].firstMatch
        XCTAssertTrue(gear.waitForExistence(timeout: 5), "Нет кнопки «Настройки»")
        gear.tap()
        XCTAssertTrue(app.navigationBars["Настройки"].waitForExistence(timeout: 5), "Настройки не открылись")
        try audit(app, "Настройки")
    }

    /// One screen's audit: every issue not in `ignored` fails the test, named with the screen and the element.
    @MainActor
    private func audit(_ app: XCUIApplication, _ screen: String) throws {
        try app.performAccessibilityAudit(for: .all) { issue in
            if Self.ignored(issue, in: app) { return true }
            let element = issue.element.map { "«\($0.label)» (\($0.elementType.rawValue), \($0.frame))" } ?? "без элемента"
            XCTFail("\(screen): \(issue.auditType) — \(element): \(issue.compactDescription)")
            return true
        }
    }

    /// What the audit reports but is not the app's to fix.
    @MainActor
    private static func ignored(_ issue: XCUIAccessibilityAuditIssue, in app: XCUIApplication) -> Bool {
        guard let element = issue.element else { return false }
        // The keyboard's suggestions over «Записать» (`SystemInputAssistantView`): three cells of the system with no
        // label while nothing is typed yet — the keyboard's own, not ours to name
        let assistant = app.otherElements["SystemInputAssistantView"]
        if issue.auditType == .sufficientElementDescription, assistant.exists,
           assistant.frame.insetBy(dx: -1, dy: -1).contains(element.frame) {
            return true
        }
        return false
    }
}
