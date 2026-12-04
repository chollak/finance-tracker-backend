import Foundation

/// The words of «Стереть записи с телефона?» (#508). Asked with the system's `confirmationDialog` over the settings
/// (#654): a sheet over the settings sheet is a sheet over a sheet, which `ios/UX.md` rules out. On «вы», as the
/// sign-in screen.
enum EraseCopyDialog {
    static let title = "Стереть записи с телефона?"
    /// What goes: the copy and the edits that wait for the sign-in — they never reach the server.
    static let erased = "Сотрутся записи на телефоне и правки, которые ждут входа. На сервере записи останутся."
    /// What stays: the queue and the settings; phrases and payments need no sign-in.
    static let kept = "Фразы и оплаты Apple\u{00A0}Pay из очереди уйдут на сервер, как раньше. Адрес сервера и токен останутся."
    static let confirm = "Стереть"
    static let dismiss = "Отмена"
    /// Under the title: what goes, then what stays.
    static let message = "\(erased)\n\(kept)"
}
