import Foundation
import Observation

/// The bar at the bottom of «Записи» and «Записать» (FT-221, FT-252): «Удалено» with «Вернуть», what went wrong with an
/// edit, or both.
struct RecordsNotice: Equatable, Identifiable, Sendable {
    /// A record «Вернуть» brings back, with its title for «Не вернул «такси» — нет связи».
    struct Item: Equatable, Sendable {
        let id: String
        let title: String
    }

    /// What «Вернуть» brings back: the record of a swipe, or every record of a phrase from the card on «Записать»
    /// (FT-252).
    struct Undo: Equatable, Sendable {
        let items: [Item]
        /// «Вернуть» is on its way: the button is off until the server answers.
        var isRestoring = false

        var ids: [String] { items.map(\.id) }

        /// «Удалено», «Удалено 2».
        var label: String {
            items.count > 1 ? "Удалено \(items.count)" : "Удалено"
        }

        /// «такси» in quotes, or «2 записи»: after «Не вернул».
        var what: String {
            items.count == 1 ? "«\(items[0].title)»" : WrittenText.records(items.count)
        }
    }

    /// A quick chip just written (#655): «Записано: Кофе · 25 000 сум» with «Отменить».
    struct Written: Equatable, Sendable {
        let clientId: UUID
        /// «Кофе · 25 000 сум».
        let line: String
        /// «Отменить» is on its way: the button is off until it is done.
        var isUndoing = false

        var label: String { "Записано: \(line)" }
    }

    /// «Ок» of «Проверить» (UI/UX audit 2026-12): «Проверено» with «Отменить» — a row taken off by a stray swipe comes
    /// back. «Ок» after «Ок» within the bar's time joins it: «Проверено 3», one «Отменить» for all.
    struct Confirmed: Equatable, Sendable {
        struct Item: Equatable, Sendable {
            let id: String
            /// It had «!»: «Отменить» puts it back; otherwise it was a new payment, only looked at on this phone.
            let wasFlagged: Bool
        }

        let items: [Item]
        var isUndoing = false

        var label: String { items.count > 1 ? "Проверено \(items.count)" : "Проверено" }
    }

    /// New for each bar: the 5 s of one bar do not end the next.
    let id: Int
    let undo: Undo?
    /// What went wrong with an edit; over «Удалено · Вернуть» when there is both.
    let message: String?
    var written: Written? = nil
    var confirmed: Confirmed? = nil

    /// The records «Вернуть» brings back; none when the bar does not offer it.
    var restorable: [String] { undo?.ids ?? [] }

    /// The whole bar in one line: what VoiceOver says.
    var text: String {
        [message, written?.label, confirmed?.label, undo?.label].compactMap { $0 }.joined(separator: ". ")
    }
}

/// What the bar shows and for how long. There is no ready toast in iOS, and the project undoes instead of asking first
/// (decision 2026-10-31). Rules (review of PR #161):
/// - a new delete takes the bar over: the record before stays deleted;
/// - a message joins the bar instead of replacing «Вернуть», and «Вернуть» of a delete confirmed later keeps it;
/// - «Вернуть» on its way keeps the bar, and its failure always shows, with its own «Вернуть»;
/// - each bar goes after 5 s; with VoiceOver on it stays until it is closed or another edit starts.
@MainActor
@Observable
final class RecordsNoticeBar {
    static let time: Duration = .seconds(5)

    private(set) var notice: RecordsNotice?

    private let wait: @Sendable (Duration) async -> Void
    private let keepsOpen: @MainActor () -> Bool
    private var shownCount = 0

    init(wait: @escaping @Sendable (Duration) async -> Void, keepsOpen: @escaping @MainActor () -> Bool) {
        self.wait = wait
        self.keepsOpen = keepsOpen
    }

    /// A new delete: the bar of the one before goes.
    func takeOver() {
        notice = nil
    }

    /// The delete went through: «Удалено · Вернуть», with what the bar says already.
    func offerUndo(_ undo: RecordsNotice.Undo) {
        put(undo: undo, message: notice?.message)
    }

    /// Next to «Вернуть» if the bar offers it.
    func say(_ message: String) {
        put(undo: notice?.undo, message: message)
    }

    /// A chip written (#655): the bar is its own — «Записано: …» with «Отменить».
    func offerWritten(_ written: RecordsNotice.Written) {
        put(undo: nil, message: nil, written: written)
    }

    /// «Ок» in «Проверить»: «Проверено · Отменить»; joins the «Проверено» the bar shows already.
    func offerConfirmed(_ item: RecordsNotice.Confirmed.Item) {
        var items = notice?.confirmed.flatMap { $0.isUndoing ? nil : $0.items } ?? []
        items.removeAll { $0.id == item.id }
        items.append(item)
        put(undo: nil, message: nil, confirmed: RecordsNotice.Confirmed(items: items))
    }

    /// `false` when the bar offers no «Проверено» or its «Отменить» is on its way already.
    func startUndoingConfirmed() -> RecordsNotice.Confirmed? {
        guard var confirmed = notice?.confirmed, !confirmed.isUndoing else { return nil }
        confirmed.isUndoing = true
        put(undo: nil, message: nil, confirmed: confirmed)
        return confirmed
    }

    /// `false` when the bar does not offer this write or its «Отменить» is on its way already.
    func startUndoingWrite(_ clientId: UUID) -> Bool {
        guard var written = notice?.written, written.clientId == clientId, !written.isUndoing else { return false }
        written.isUndoing = true
        put(undo: nil, message: nil, written: written)
        return true
    }

    /// `false` when the bar does not offer these records or its «Вернуть» is on its way already.
    func startRestoring(_ ids: [String]) -> Bool {
        guard var undo = notice?.undo, undo.ids == ids, !undo.isRestoring else { return false }
        undo.isRestoring = true
        put(undo: undo, message: nil)
        return true
    }

    /// Back on the server: its «Вернуть» goes; a message that came meanwhile stays.
    func restored(_ ids: [String]) {
        guard notice?.undo?.ids == ids else { return }
        put(undo: nil, message: notice?.message)
    }

    /// Never lost to a newer bar: the records stay deleted unless this one brings them back.
    func restoreFailed(_ items: [RecordsNotice.Item], message: String) {
        put(undo: RecordsNotice.Undo(items: items), message: message)
    }

    /// Gone on the server: nothing to bring back.
    func restoreGone(_ ids: [String], message: String) {
        put(undo: notice?.undo?.ids == ids ? nil : notice?.undo, message: message)
    }

    /// Closed with VoiceOver («Закрыть» or the escape gesture).
    func dismiss() {
        notice = nil
    }

    private func put(
        undo: RecordsNotice.Undo?, message: String?, written: RecordsNotice.Written? = nil,
        confirmed: RecordsNotice.Confirmed? = nil
    ) {
        guard undo != nil || message != nil || written != nil || confirmed != nil else {
            notice = nil
            return
        }
        shownCount += 1
        let shownNow = RecordsNotice(id: shownCount, undo: undo, message: message, written: written, confirmed: confirmed)
        notice = shownNow
        Task { [wait] in
            await wait(Self.time)
            // A newer bar keeps its own 5 s; «Вернуть» or «Отменить» on its way waits for the answer
            guard notice?.id == shownNow.id, shownNow.undo?.isRestoring != true, shownNow.written?.isUndoing != true,
                  shownNow.confirmed?.isUndoing != true,
                  !keepsOpen() else { return }
            notice = nil
        }
    }
}
