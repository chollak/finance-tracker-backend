import Foundation

/// What the queue is doing, for «Отправить очередь», «Записи» and the payment's «уйдёт позже». Under the microphone
/// the card of the last phrase says it (FT-252, `LastPhrase`).
enum QueueStatus {
    /// What «Отправить очередь» answers once it has sent what it could: «В очереди: N — » and why, in the words of the
    /// payment's notice (#236).
    static func afterSending(_ state: QueueState, configured: Bool, now: Date) -> String {
        if let problem = problem(state, configured: configured) { return problem }
        let pending = pendingCount(state)
        if pending > 0 { return "В очереди: \(pending) — \(whyLater(state, now: now))" }
        // Not sent by itself: «Всё отправлено» would hide it (#610)
        // A chip taken back is on no screen to be sent again or taken off (#674)
        let stuck = state.captures.count { $0.state == .stuck && !$0.undone }
        return stuck > 0 ? "Не уходит: \(stuck) — отправьте ещё раз или уберите в «Записать…»" : "Всё отправлено"
    }

    /// Why a record goes later, by the reason the queue kept (`QueueWait`), as the card on «Записать» says it (FT-252,
    /// FT-256): after the dash of the payment's notice and of «Отправить очередь» (#236). The settings and the token
    /// come before it, each with its own words.
    static func whyLater(_ state: QueueState, now: Date) -> String {
        switch state.wait {
        case .offline?:
            return "нет связи, уйдёт, когда появится сеть"
        case .noAnswer?:
            return "сервер не ответил, уйдёт позже"
        case .serverError?:
            return "сервер ответил ошибкой, уйдёт позже"
        case .busy?, nil:
            // No reason kept: not tried yet, or the server answered the records before it in the same pass and the time
            // ran out on a long queue (#219)
            return asksToWait(state, now: now) ? "сервер просит подождать, уйдёт позже" : "уйдёт позже"
        }
    }

    /// The server's 429 pause is still on (`QueueState.notBefore` ahead), or a 429 came without a time. New settings
    /// take the reason off and keep `notBefore`, so a pause long over says nothing.
    static func asksToWait(_ state: QueueState, now: Date) -> Bool {
        guard let notBefore = state.notBefore else { return state.wait == .busy }
        return notBefore > now
    }

    static func pendingCount(_ state: QueueState) -> Int {
        state.captures.count { $0.state == .pending }
    }

    /// What waits without its amount in the sums of Home: phrases and payments. A ready record (#655) is in them
    /// already (`ReadyRecordsOverlay`).
    static func awaitingAmounts(_ state: QueueState) -> Int {
        state.captures.count { $0.state == .pending && $0.record == nil }
    }

    /// On the screen and in the notification of FT-253 alike.
    static let tokenRefusedText = "Сервер не принял токен — проверьте токен в настройках Kapelka"

    private static func problem(_ state: QueueState, configured: Bool) -> String? {
        if !configured { return "Войдите в Kapelka через Telegram — записи уйдут сами" }
        if state.tokenRefused { return tokenRefusedText }
        return nil
    }
}
