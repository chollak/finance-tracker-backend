import Foundation

/// The row «Настройка телефона» in the settings (#654). While the address or the token is not saved it stands on top
/// with what is missing; once both are, it goes to the bottom with the server's host — set up once, rarely opened.
struct PhoneSetupLine: Equatable {
    static let title = "Настройка телефона"

    let needsSetup: Bool
    let subtitle: String

    /// What VoiceOver reads: «Внимание» before what is missing, as the cards' warnings (#433).
    var spoken: String {
        needsSetup ? "\(Self.title). Внимание. \(subtitle)" : "\(Self.title). \(subtitle)"
    }

    /// From what is saved, not what is typed: the row says whether the queue can go.
    static func of(address: URL?, hasToken: Bool) -> PhoneSetupLine {
        switch (address, hasToken) {
        case (nil, false):
            PhoneSetupLine(needsSetup: true, subtitle: "Нужны адрес сервера и токен")
        case (nil, true):
            PhoneSetupLine(needsSetup: true, subtitle: "Нужен адрес сервера")
        case (.some, false):
            PhoneSetupLine(needsSetup: true, subtitle: "Нужен токен")
        case let (.some(address), true):
            PhoneSetupLine(needsSetup: false, subtitle: "\(address.host() ?? address.absoluteString) · токен сохранён")
        }
    }
}
