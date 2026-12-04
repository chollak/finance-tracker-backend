import Foundation
import Testing
@testable import Kapelka

/// The row «Настройка телефона» in the settings (#654): on top with a note while the address or the token is not saved,
/// at the bottom with what is saved once both are.
@Suite("Настройки: строка «Настройка телефона»")
struct PhoneSetupLineTests {
    private static let address = URL(string: "https://kapelka-pc.example-tailnet.ts.net")

    @Test("ничего не сохранено — сверху, нужны адрес и токен")
    func nothingSaved() {
        let line = PhoneSetupLine.of(address: nil, hasToken: false)
        #expect(line.needsSetup)
        #expect(line.subtitle == "Нужны адрес сервера и токен")
    }

    @Test("нет токена — сверху, нужен токен")
    func noToken() {
        let line = PhoneSetupLine.of(address: Self.address, hasToken: false)
        #expect(line.needsSetup)
        #expect(line.subtitle == "Нужен токен")
    }

    @Test("нет адреса — сверху, нужен адрес")
    func noAddress() {
        let line = PhoneSetupLine.of(address: nil, hasToken: true)
        #expect(line.needsSetup)
        #expect(line.subtitle == "Нужен адрес сервера")
    }

    @Test("адрес и токен есть — внизу, с хостом сервера")
    func configured() {
        let line = PhoneSetupLine.of(address: Self.address, hasToken: true)
        #expect(!line.needsSetup)
        #expect(line.subtitle == "kapelka-pc.example-tailnet.ts.net · токен сохранён")
    }

    @Test("подпись для VoiceOver называет пометку")
    func spokenNamesTheNote() {
        #expect(PhoneSetupLine.of(address: nil, hasToken: false).spoken
            == "Настройка телефона. Внимание. Нужны адрес сервера и токен")
        #expect(PhoneSetupLine.of(address: Self.address, hasToken: true).spoken
            == "Настройка телефона. kapelka-pc.example-tailnet.ts.net · токен сохранён")
    }
}

/// The settings' fields, shared by the sheet and «Настройка телефона» (#654): an edit drops the answer of «Проверить
/// связь», as it did on one screen (#283).
@MainActor
@Suite("Настройки: поля адреса и токена")
struct SettingsDraftTests {
    @Test("правка адреса или токена сбрасывает ответ проверки")
    func editClearsCheck() {
        let draft = SettingsDraft(address: "https://a.ts.net", hasToken: false)
        draft.checkLine.finish(draft.checkLine.start(), with: "Сервер доступен, токен принят")

        draft.address = "https://b.ts.net"
        #expect(draft.checkLine.text == nil)

        draft.checkLine.finish(draft.checkLine.start(), with: "Сервер доступен, токен принят")
        draft.token = "abc"
        #expect(draft.checkLine.text == nil)
    }

    @Test("подсказка поля токена: сохранён ли он")
    func tokenPlaceholder() {
        #expect(SettingsDraft(address: "", hasToken: false).tokenPlaceholder == "Токен")
        #expect(SettingsDraft(address: "", hasToken: true).tokenPlaceholder
            == "Сохранён — вставьте новый, чтобы заменить")
    }

    @Test("несохранённые адрес или токен держат лист от свайпа")
    func changedHoldsTheSheet() {
        let draft = SettingsDraft(address: "https://a.ts.net", hasToken: true)
        #expect(!draft.isChanged)
        draft.address = "https://b.ts.net"
        #expect(draft.isChanged)
        draft.address = "https://a.ts.net"
        #expect(!draft.isChanged)
        draft.token = "abc"
        #expect(draft.isChanged)
    }
}
