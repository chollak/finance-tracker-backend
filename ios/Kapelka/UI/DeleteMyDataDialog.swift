import Foundation

/// The words of «Удалить мои данные» (#786) — the same as the Mini App's sheet (`webapp/src/features/delete-my-data`).
/// Asked with the system's `confirmationDialog` over the settings, as «Стереть записи с телефона» (#654): a sheet over
/// the settings sheet is ruled out by `ios/UX.md`. On «вы», as the sign-in screen.
enum DeleteMyDataDialog {
    static let button = "Удалить мои данные"
    static let title = "Удалить все данные?"
    static let message = "Записи, счета, категории, цели и настройки удалятся с сервера навсегда — вернуть их не "
        + "получится. Kapelka на этом телефоне выйдет из аккаунта и сотрёт свою копию записей."
    static let confirm = "Удалить всё"
    static let dismiss = "Оставить"

    /// What the alert says when the server did not delete: nothing changed, on the phone either.
    struct Failure: Equatable, Sendable {
        let title: String
        let detail: String
    }

    static let failureTitle = "Не получилось удалить данные"

    /// Why the server did not delete, by its answer; the phone keeps everything in each case.
    static func failure(_ failure: SignInFailure) -> Failure {
        let detail: String = switch failure {
        case .noAddress: "Нет адреса сервера. Ничего не изменилось"
        case .later(.offline): "Нет связи с сервером. Ничего не изменилось — попробуйте, когда появится сеть"
        case .tooMany: "Слишком много попыток. Ничего не изменилось — попробуйте через 15 минут"
        case .signedOut: "Вход закончился. Войдите снова и повторите"
        default: "Ничего не изменилось — попробуйте ещё раз"
        }
        return Failure(title: failureTitle, detail: detail)
    }
}
