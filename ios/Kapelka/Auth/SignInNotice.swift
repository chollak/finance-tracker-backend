import Foundation

/// What the sign-in screen says under its button when the sign-in went back to the start or did not begin — the
/// browser's notices (`webLogin.ts`, `LOGIN_NOTICES`), on «вы» as there.
struct SignInNotice: Equatable, Sendable {
    let title: String
    let detail: String

    static let rejected = SignInNotice(title: "Вход отклонён", detail: "В Telegram нажали «Это не я»")
    static let unavailable = SignInNotice(
        title: "Вход через Telegram недоступен",
        detail: "Попробуйте через несколько минут"
    )
    static let tooMany = SignInNotice(title: "Слишком много попыток", detail: "Попробуйте через 15 минут")
    static let failed = SignInNotice(
        title: "Не получилось начать вход",
        detail: "Проверьте связь и попробуйте ещё раз"
    )
    static let noAddress = SignInNotice(title: "Нет адреса сервера", detail: "Укажите адрес в настройках Kapelka")
    static let notAllowed = SignInNotice(
        title: "Этому аккаунту вход закрыт",
        detail: "Войдите тем аккаунтом Telegram, которым пишете боту"
    )
    /// The session ended by itself (401): the user did not press «Выйти».
    static let ended = SignInNotice(
        title: "Вход закончился",
        detail: "Войдите снова — записи в очереди на телефоне никуда не делись"
    )

    /// Why a login could not start, by the server's answer.
    static func startFailed(_ failure: SignInFailure) -> SignInNotice {
        switch failure {
        case .noAddress: noAddress
        case .unavailable: unavailable
        case .tooMany: tooMany
        case .notAllowed: notAllowed
        default: failed
        }
    }

    /// «5 минут, до 19:47»: the end of the link on the phone's clock.
    static func expiryLine(_ expiresAt: Date, calendar: Calendar) -> String {
        "5 минут, до \(RussianDate.formatter("HH:mm", calendar).string(from: expiresAt))"
    }
}
