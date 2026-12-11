import Foundation

/// The card «Последняя фраза» on «Записать» (FT-252, decision 2026-10-31 «отклик на каждое действие»): the way of the
/// last phrase — «„фраза“», «Отправляю…» — and what became of each of its records, from the answer the queue kept
/// (FT-255). It lives until the next phrase and says the same after a restart: the queue and `LastPhraseMarks` are on
/// disk. Only phrases: a payment answers with a haptic and a notification (FT-251, FT-253). In place of the queue's line
/// under the microphone; «Требует внимания» does not repeat its phrase.
struct LastPhrase: Equatable, Sendable {
    /// One line under «„фраза“».
    struct Line: Equatable, Identifiable, Sendable {
        enum Kind: Hashable, Sendable {
            /// On the phone or on its way: «Отправляю…» with a `ProgressView`.
            case sending
            case offline
            case noAnswer
            /// Went before, and the queue kept no reason: «Уйдёт позже» (#249).
            case later
            /// 429: until `QueueState.notBefore`, or «уйдёт позже» when the server named no time (#543).
            case busy
            case notConfigured
            case tokenRefused
            case written
            /// «Записал, проверь».
            case review
            /// Deleted on the server, or taken off the phone.
            case deleted
            case withoutAmount
            /// Refused by the server for what it says (#299, #558): «Не записал: машина — сумма больше …».
            case notWritten
            case notFound
            /// 400.
            case refused
            /// «Не уходит» (#610): Kapelka failed on it five times.
            case stuck
            /// A command over past records (#896): the assistant's answer — «Удалить «Такси»?», «Поправил».
            case assistant
        }

        /// Under «Записал, проверь»: why the server is unsure, as far as the phone knows.
        enum Explanation: Equatable, Sendable {
            /// «Что я предположил» — a line per guess (FT-255, the lines of `RecordReview`).
            case assumed([String])
            /// No guesses kept — a repeat after a lost answer: the general phrase (`RecordReview.unsureText`).
            case unsure
        }

        let id: String
        let kind: Kind
        let text: String
        let explanation: Explanation?
        /// The record a tap opens in «Записи» (FT-254); `nil` for a line with no live record behind it.
        let record: String?
        /// A record written (#937): the card shows its amount large and the rest under it, not one long sentence.
        var written: Written? = nil

        /// «−2 500 сум» and «TASHKENT METRO · Транспорт · Карта».
        struct Written: Equatable, Sendable {
            let amount: String
            let details: String
        }

        var opens: OpenTarget? {
            record.map { OpenTarget(.records, record: $0) }
        }
    }

    /// What «Удалить» does in this state.
    enum Deletion: Equatable, Sendable {
        /// Waits on the phone: it goes from the phone and is never sent, as the swipe on «Записать» (FT-220).
        case fromPhone(UUID)
        /// Written: `DELETE` of each live record of the phrase, «Удалено N · Вернуть» on the bar (FT-221).
        case onServer([RecordsNotice.Item])
        /// «Не уходит» (#610): «Убрать» — it goes from the phone as a waiting one does.
        case stuck(UUID)
    }

    /// What the card's own «Удалить» could not do, said under the phrase while it still waits.
    struct Note: Equatable, Sendable {
        let clientId: UUID
        let text: String
        /// «Уже отправляется»: true only while that request is out — once it failed, «Удалить» works again (review of
        /// PR #171).
        var whileSending = false
    }

    /// The assistant's buttons under its answer (#896): «Удалить» / «Поправить», records to choose from, «Отменить».
    struct Assistant: Equatable, Sendable {
        var confirm: AssistantChoice?
        var choices: [AssistantChoice]
        /// «Отменить» of a change made.
        var undo: JSONValue?
        /// A tap is on its way: the buttons wait.
        var acting: Bool

        /// It still asks: a confirmation or a choice — the card is not done with.
        var asks: Bool { confirm != nil || !choices.isEmpty }
        var isEmpty: Bool { !asks && undo == nil }
    }

    /// What a tap on the assistant's buttons made of its answer (#896), kept by `LastPhraseCard` for the phrase.
    struct AssistantProgress: Equatable, Sendable {
        let clientId: UUID
        /// The answer now: what was done, or the first answer while nothing came.
        var answer: String?
        /// The buttons now; `nil` after «Отменить» — the undo is the end of it.
        var reply: CaptureAssistant?
        var acting = false
        var problem: String?
    }

    /// What the card is built from besides the queue.
    struct Context {
        var configured: Bool
        var marks: LastPhraseMarks?
        /// `GET /api/accounts`, for a repeat that names no account (FT-255).
        var accountNames: [String: String] = [:]
        /// The records «Вернуть» on the bar brings back now: shown as written until the bar goes.
        var undoing: Set<String> = []
        /// The card's «Удалить» is on its way.
        var deleting = false
        /// The microphone is writing this phrase to the phone now.
        var saving: String?
        var note: Note?
        /// The last request the server answered with a 5xx (#799): shown under «Сервер ответил ошибкой».
        var failedRequest: String? = nil
        /// The assistant's answer as its buttons changed it (#896).
        var assistant: AssistantProgress? = nil
        var now: Date
        var calendar: Calendar
    }

    /// The phrase waits for the sign-in through Telegram, or — on the owner's phone — for the token (#939).
    static let signInText = "Войдите через Telegram — запись уйдёт сама"

    /// The phrase's `clientId`; `nil` while the microphone is still writing it to the phone.
    let id: UUID?
    /// «„кофе 25к, такси“» — what was said or typed.
    let heard: String
    let lines: [Line]
    /// Under the lines: what the card cannot know.
    let footnote: String?
    /// «Номер запроса: …» under a server error (#799): small, selectable — to find the server's log line.
    let requestId: String?
    let note: String?
    /// «Удалить»; `nil` — no button: on its way, nothing left to delete.
    let deletion: Deletion?
    /// «Настройки»: no address and token, or the token refused.
    let opensSettings: Bool
    /// «Отправить сейчас»: it waits for a network or the server, or went before with no reason kept, and a try now may
    /// go.
    let offersSendNow: Bool
    /// «Отправить ещё раз»: the phrase does not go (#610); the tap makes it wait again.
    let offersRetry: Bool
    /// The assistant's buttons (#896); `nil` — not a command, or nothing left to tap.
    let assistant: Assistant?

    /// What changes when the phrase moves on — a new phrase, «Отправляю…» → «Записал»: then the screen brings the card
    /// into sight over the keyboard (review of PR #171).
    var progress: [String] {
        [id?.uuidString ?? heard] + lines.map { "\($0.id) \($0.kind)" }
    }

    /// The phrase has come to its end — written, refused, deleted: nothing more happens to it by itself (#884). Waiting,
    /// on its way or «Не уходит» — not settled.
    var isSettled: Bool {
        id != nil && !lines.isEmpty && lines.allSatisfy { Self.settledKinds.contains($0.kind) }
            && assistant?.asks != true
    }

    private static let settledKinds: Set<Line.Kind> = [
        .written, .review, .deleted, .withoutAmount, .notWritten, .notFound, .refused, .assistant,
    ]

    static let sendingText = "Отправляю…"
    /// The line of a phrase taken off the phone — «Удалено с телефона»; a record deleted on the server is a line
    /// «Удалено: …» with the record's id.
    static let removedLineId = "removed"
    /// The card's words for a phrase taken off the phone; the swipe «Удалить» on «Записать» says them too (#346).
    static let removedText = "Удалено с телефона"
    static let notFoundText = "Не нашёл операцию — скажите \(NotWrittenText.withAmount), например: „кофе 25 тысяч“"
    /// After a lost answer with neither «без суммы» nor what the server refused (#558): since #440 the server keeps them
    /// for a repeat, so this is a phrase written whole, one sent before #440, or one whose leftovers were not kept.
    static let repeatedFootnote = "Первый ответ потерялся — не знаю, всё ли из фразы записано"

    /// The last phrase in the queue, payments and ready records (#655) left out: added last, so the newest.
    static func capture(in state: QueueState) -> Capture? {
        state.captures.last(where: \.isPhrase)
    }

    /// The phrase the card shows: the queue's last one, unless it or a newer one was taken off the phone (`nil` then).
    static func shownCapture(in state: QueueState, marks: LastPhraseMarks?) -> Capture? {
        guard let capture = capture(in: state), !isRemoved(capture, marks) else { return nil }
        return capture
    }

    /// Taken off the phone: this one — the queue's next state is not on the screen yet — or a newer one.
    private static func isRemoved(_ capture: Capture?, _ marks: LastPhraseMarks?) -> Bool {
        guard let marks, let removed = marks.removed else { return false }
        guard let capture else { return true }
        return marks.clientId == capture.clientId || removed.capturedAt > capture.capturedAt
    }

    static func of(_ state: QueueState, _ context: Context) -> LastPhrase? {
        let capture = capture(in: state)
        if let saving = context.saving, !isQueued(saving, capture) {
            return LastPhrase(id: nil, heard: heard(saving), lines: [sendingLine])
        }
        if let marks = context.marks, let removed = marks.removed, isRemoved(capture, marks) {
            return removedCard(marks.clientId, removed)
        }
        guard let capture else { return nil }
        switch capture.state {
        case .pending:
            return pending(capture, state, context)
        case .rejected:
            let line = Line(
                id: "refused",
                kind: .refused,
                text: "Не записал: \(RejectionText.shown(for: capture.rejection))",
                explanation: nil,
                record: nil
            )
            return LastPhrase(id: capture.clientId, heard: heard(capture.text), lines: [line])
        case .sent:
            return written(capture, context)
        case .stuck:
            let line = Line(id: "way", kind: .stuck, text: stuckText, explanation: nil, record: nil)
            return LastPhrase(
                id: capture.clientId,
                heard: heard(capture.text),
                lines: [line],
                requestId: context.failedRequest,
                deletion: .stuck(capture.clientId),
                offersRetry: true
            )
        }
    }

    /// «Не уходит — сервер 5 раз ответил ошибкой».
    static let stuckText = "Не уходит — сервер \(CaptureQueue.internalErrorLimit) раз ответил ошибкой"

    // MARK: On the phone

    private static let sendingLine = Line(id: "way", kind: .sending, text: sendingText, explanation: nil, record: nil)

    /// The microphone's phrase is in the queue already: the queue's card, so «Требует внимания» does not show it too.
    private static func isQueued(_ saving: String, _ capture: Capture?) -> Bool {
        guard let capture, capture.state == .pending, capture.attempts == 0 else { return false }
        return capture.text == saving.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func pending(_ capture: Capture, _ state: QueueState, _ context: Context) -> LastPhrase {
        let removable = Deletion.fromPhone(capture.clientId)
        let note = context.note.flatMap { note in
            note.clientId == capture.clientId && (!note.whileSending || state.sendingId == capture.clientId)
                ? note.text : nil
        }
        func card(
            _ kind: Line.Kind, _ text: String, settings: Bool = false, sendNow: Bool = false, requestId: String? = nil
        ) -> LastPhrase {
            LastPhrase(
                id: capture.clientId,
                heard: heard(capture.text),
                lines: [Line(id: "way", kind: kind, text: text, explanation: nil, record: nil)],
                requestId: requestId,
                note: note,
                deletion: removable,
                opensSettings: settings,
                offersSendNow: sendNow
            )
        }
        // On its way: no «Удалить» — a timeout would not say whether the server wrote it
        let sending = LastPhrase(id: capture.clientId, heard: heard(capture.text), lines: [sendingLine], note: note)
        // One request at a time, oldest first: one out now means this one goes in the same pass
        if state.sendingId != nil { return sending }
        // #939: a new person has no token — the sign-in through Telegram sends the phrase
        if !context.configured { return card(.notConfigured, LastPhrase.signInText, settings: true) }
        if state.tokenRefused { return card(.tokenRefused, "Сервер не принял токен", settings: true) }
        if let notBefore = state.notBefore, notBefore > context.now {
            let time = RussianDate.formatter("HH:mm", context.calendar).string(from: notBefore)
            return card(.busy, "Сервер просит подождать — уйдёт в \(time)")
        }
        // Never tried and first in line: the reason is an older attempt's — a phrase taken off the phone, other
        // settings — and this one goes now. Behind a waiting record it waits for the same reason
        let waitsBehind = state.captures.prefix { $0.clientId != capture.clientId }.contains { $0.state == .pending }
        if capture.attempts == 0, !waitsBehind { return sending }
        switch state.wait {
        case .offline?:
            return card(.offline, "Нет связи — уйдёт, когда появится сеть", sendNow: true)
        case .noAnswer?:
            return card(.noAnswer, "Сервер не ответил — уйдёт позже", sendNow: true)
        case .serverError?:
            return card(
                .noAnswer,
                "Сервер ответил ошибкой — попробую ещё раз позже",
                sendNow: true,
                requestId: context.failedRequest
            )
        case .busy? where QueueStatus.asksToWait(state, now: context.now):
            // 429 without a time: no pause to wait out, so the queue does not send it by itself — the words of
            // «Отправить очередь» (#543), and «Отправить сейчас» tries now
            return card(.busy, "Сервер просит подождать — уйдёт позже", sendNow: true)
        case .busy?:
            // The pause is over: the queue sends it now
            return sending
        case nil:
            // Went before, and the queue kept no reason: the server answered the records before it in the same pass and
            // the time ran out on a long queue (#219), or new settings took the old reason off — «Сервер не ответил»
            // would be untrue. No reason, no reason said: the words of «Отправить очередь» (`QueueStatus.whyLater`,
            // #236, #249), and «Отправить сейчас» sends it now
            return card(.later, "Уйдёт позже", sendNow: true)
        }
    }

    private static func removedCard(_ clientId: UUID, _ removed: LastPhraseMarks.Removed) -> LastPhrase {
        let text = removed.mayBeOnServer
            ? "\(removedText) — она уже уходила на сервер, проверьте «Записи»"
            : removedText
        let line = Line(id: removedLineId, kind: .deleted, text: text, explanation: nil, record: nil)
        return LastPhrase(id: clientId, heard: heard(removed.text), lines: [line])
    }

    // MARK: The server's answer

    private static func written(_ capture: Capture, _ context: Context) -> LastPhrase {
        let reply = capture.reply ?? CaptureReply(status: .saved, title: "Записал", summary: "")
        if let command = reply.assistant {
            return answered(capture, command, context.assistant?.clientId == capture.clientId ? context.assistant : nil)
        }
        let marked = context.marks?.clientId == capture.clientId ? context.marks?.deleted ?? [] : []
        var lines: [Line] = []
        var live: [RecordsNotice.Item] = []
        for record in reply.records {
            let line = text(of: record, accountNames: context.accountNames)
            if record.isDeleted || (marked.contains(record.id) && !context.undoing.contains(record.id)) {
                lines.append(Line(id: record.id, kind: .deleted, text: "Удалено: \(line)", explanation: nil, record: nil))
                continue
            }
            // Deleted, «Вернуть» still on the bar: as written until the bar goes, nothing to open or delete
            let offered = marked.contains(record.id)
            lines.append(Line(
                id: record.id,
                kind: record.needsReview ? .review : .written,
                text: "\(WrittenText.title(needsReview: record.needsReview)): \(line)",
                explanation: record.needsReview ? explanation(of: record) : nil,
                record: offered ? nil : record.id,
                written: Line.Written(
                    amount: WrittenText.amount(record),
                    details: (WrittenText.details(record) + [accountName(of: record, context.accountNames)].compactMap { $0 })
                        .joined(separator: " · ")
                )
            ))
            if !offered {
                live.append(RecordsNotice.Item(id: record.id, title: title(of: record)))
            }
        }
        lines += unwritten(reply)
        return LastPhrase(
            id: capture.clientId,
            heard: heard(capture.text),
            lines: lines,
            footnote: lostDetails(reply) ? repeatedFootnote : nil,
            deletion: live.isEmpty || context.deleting ? nil : .onServer(live)
        )
    }

    /// A command over past records (#896): the assistant's answer and its buttons, as the last tap left them.
    private static func answered(
        _ capture: Capture, _ command: CaptureAssistant, _ progress: AssistantProgress?
    ) -> LastPhrase {
        // After a tap — its answer's buttons, none after «Отменить»; before — the first answer's
        let reply: CaptureAssistant? = progress == nil ? command : progress?.reply
        let text = progress?.answer ?? command.answer
        let line = Line(id: "assistant", kind: .assistant, text: text, explanation: nil, record: nil)
        let buttons = reply.map {
            Assistant(
                confirm: $0.confirm,
                choices: $0.choices ?? [],
                undo: $0.done?.undo,
                acting: progress?.acting ?? false
            )
        }
        return LastPhrase(
            id: capture.clientId,
            heard: heard(capture.text),
            lines: [line],
            note: progress?.problem,
            assistant: buttons?.isEmpty == false ? buttons : nil
        )
    }

    /// A repeat read from the database: no account names or guesses (FT-255); «без суммы» and refusals only when kept
    /// (#558, #440). A repeat that came while the first request was still written carries the first's whole answer
    /// (`quickCaptureService.ts`, `once`) — the account names in it tell it apart (review of PR #171).
    private static func lostDetails(_ reply: CaptureReply) -> Bool {
        reply.repeated && reply.withoutAmount.isEmpty && reply.notWritten.isEmpty
            && reply.records.allSatisfy { $0.accountName == nil }
    }

    /// What the server refused (#558), «без суммы» and «не нашёл»; an answer without records (a transfer between
    /// own accounts, #763) — its ack alone.
    private static func unwritten(_ reply: CaptureReply) -> [Line] {
        var lines = NotWrittenText.lines(reply.notWritten).enumerated().map { index, text in
            Line(id: "not-written-\(index)", kind: .notWritten, text: text, explanation: nil, record: nil)
        }
        if let text = NotWrittenText.withoutAmountLine(reply.withoutAmount) {
            lines.append(Line(id: "without-amount", kind: .withoutAmount, text: text, explanation: nil, record: nil))
        }
        guard lines.isEmpty else { return lines }
        guard reply.records.isEmpty else { return [] }
        if reply.status == .noTransaction {
            return [Line(id: "not-found", kind: .notFound, text: notFoundText, explanation: nil, record: nil)]
        }
        let review = reply.status == .needsReview
        let text = reply.summary.isEmpty
            ? WrittenText.title(needsReview: review)
            : "\(WrittenText.title(needsReview: review)): \(reply.summary)"
        return [Line(id: "ack", kind: review ? .review : .written, text: text, explanation: nil, record: nil)]
    }

    /// «кофе · Кафе · −25 000 сум · Карта»: the line of the notices (`WrittenText`) and the account — by name from the
    /// answer, by `accountId` after a repeat, or none.
    private static func text(of record: CapturedRecord, accountNames: [String: String]) -> String {
        [WrittenText.line(record), accountName(of: record, accountNames)].compactMap { $0 }.joined(separator: " · ")
    }

    private static func accountName(of record: CapturedRecord, _ accountNames: [String: String]) -> String? {
        record.accountName ?? record.accountId.flatMap { accountNames[$0] }
    }

    /// The guesses of the answer, whenever they came — a repeat from the database has none (FT-255); none — the general
    /// phrase.
    private static func explanation(of record: CapturedRecord) -> Line.Explanation {
        let assumed = RecordReview.lines(record.assumptions, category: record.category)
        return assumed.isEmpty ? .unsure : .assumed(assumed)
    }

    /// For «Не удалил «хлеб» — нет связи»: the note, else the category, as a row of «Записи» names it.
    private static func title(of record: CapturedRecord) -> String {
        let note = record.description.trimmingCharacters(in: .whitespacesAndNewlines)
        return note.isEmpty ? record.category : note
    }

    /// The phrase in quotes: typed and said alike — «Услышал» was untrue of a typed one (UX audit 2026-12-06).
    private static func heard(_ text: String) -> String {
        "«\(text)»"
    }

    private init(
        id: UUID?,
        heard: String,
        lines: [Line],
        footnote: String? = nil,
        requestId: String? = nil,
        note: String? = nil,
        deletion: Deletion? = nil,
        opensSettings: Bool = false,
        offersSendNow: Bool = false,
        offersRetry: Bool = false,
        assistant: Assistant? = nil
    ) {
        self.id = id
        self.heard = heard
        self.lines = lines
        self.footnote = footnote
        self.requestId = requestId
        self.note = note
        self.deletion = deletion
        self.opensSettings = opensSettings
        self.offersSendNow = offersSendNow
        self.offersRetry = offersRetry
        self.assistant = assistant
    }
}
