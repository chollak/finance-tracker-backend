import Observation

/// The settings' fields as typed (#654): the sheet saves them, «Настройка телефона» edits and checks them. One object
/// for both screens, so going back and forth keeps what was typed until «Сохранить» or «Отмена».
@MainActor
@Observable
final class SettingsDraft {
    var address: String {
        // The answer was for the fields as they were (#283)
        didSet { if address != oldValue { checkLine.fieldsChanged() } }
    }

    var token = "" {
        didSet { if token != oldValue { checkLine.fieldsChanged() } }
    }

    /// Read from Keychain as the sheet opens (#284) — not on each redraw, which is each letter typed.
    var hasToken: Bool
    var checkLine = ConnectionCheckLine()
    /// Why «Сохранить» refused.
    var error: String?
    /// The token's field is UIKit's (#338): `@FocusState` does not reach it.
    var tokenFocused = false

    init(address: String, hasToken: Bool) {
        self.address = address
        self.hasToken = hasToken
    }

    var tokenPlaceholder: String {
        hasToken ? "Сохранён — вставьте новый, чтобы заменить" : "Токен"
    }
}
