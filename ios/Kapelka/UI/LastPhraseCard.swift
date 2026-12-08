import Foundation
import Observation

/// What the card «Последняя фраза» (FT-252) keeps and does besides the queue: «Удалить» by the phrase's state, the
/// phrase's records deleted on the server (`LastPhraseMarks`, on disk), and the account names after a lost answer.
/// «Удалить» of written records goes through «Записи»' own list (`RecordsList.delete`): «Записи» hide them, and its bar
/// — shown on both tabs — offers «Вернуть» for all of them. The list tells back what the server deleted and gave back
/// (`RecordsList.changed`), a swipe in «Записи» too.
@MainActor
@Observable
final class LastPhraseCard {
    private var state = QueueState()
    private var marks: LastPhraseMarks?
    private var accountNames: [String: String] = [:]
    private var deleting = false
    private var note: LastPhrase.Note?
    /// What the assistant's buttons made of its answer (#896).
    private var assistant: LastPhrase.AssistantProgress?
    /// The phrase whose account names came: once per phrase. One that did not come is asked again on the next state of
    /// the queue (review of PR #171).
    @ObservationIgnored private var namedAccounts: UUID?
    /// `GET /api/accounts` is on its way: the states meanwhile ask nothing more.
    @ObservationIgnored private var askingAccounts = false

    @ObservationIgnored private let queue: CaptureQueue
    @ObservationIgnored private let records: RecordsList
    @ObservationIgnored private let memory: LastPhraseMemory
    @ObservationIgnored private let accounts: @Sendable () async -> [RecordAccount]?
    @ObservationIgnored private let apply: @Sendable (JSONValue) async -> Result<AskAnswer, RecordsFailure>

    /// `accounts`: `GET /api/accounts`, `nil` when they did not come. `apply`: `POST /api/ask/apply` of an assistant's
    /// button (#896), the copy brought up to the server after it (`AskService.apply`).
    init(
        queue: CaptureQueue,
        records: RecordsList,
        memory: LastPhraseMemory,
        accounts: @escaping @Sendable () async -> [RecordAccount]?,
        apply: @escaping @Sendable (JSONValue) async -> Result<AskAnswer, RecordsFailure> = { _ in
            .failure(.notConfigured)
        }
    ) {
        self.queue = queue
        self.records = records
        self.memory = memory
        self.accounts = accounts
        self.apply = apply
        marks = memory.marks
        records.changed = { [weak self] change in self?.recordsChanged(change) }
    }

    /// Each state of the queue, as the screen gets it.
    func queueChanged(_ state: QueueState) {
        self.state = state
        askAccountNamesIfNeeded()
    }

    /// The settled phrase seen on «Записать» before this opening of the sheet: not shown again (#884). The card answers a
    /// phrase just sent; a record still to check is in «Проверить», what still needs a tap — in «Требует внимания».
    private var settled: UUID?

    /// The sheet «Записать» opened: what was seen settled before goes; `current` — the card as it is now, seen now.
    func sheetOpened(current: LastPhrase?) {
        settled = memory.seen
        seen(current)
    }

    /// The card as the sheet shows it now: a settled phrase is seen, and the next opening does not show it.
    func seen(_ phrase: LastPhrase?) {
        guard let phrase, phrase.isSettled, let id = phrase.id, memory.seen != id else { return }
        memory.seen = id
    }

    /// The card on the sheet: as `shown`, without the phrase seen settled before this opening.
    func onSheet(_ phrase: LastPhrase?) -> LastPhrase? {
        guard let phrase, let settled, phrase.id == settled, phrase.isSettled else { return phrase }
        return nil
    }

    /// The card now; `nil` before the first phrase. `saving`: the microphone writes this phrase to the phone now.
    func shown(configured: Bool, saving: String?, now: Date, calendar: Calendar) -> LastPhrase? {
        LastPhrase.of(state, LastPhrase.Context(
            configured: configured,
            marks: marks,
            accountNames: accountNames,
            undoing: Set(records.notice?.restorable ?? []),
            deleting: deleting,
            saving: saving,
            note: note,
            failedRequest: FailedRequests.shared.latest(now: now),
            assistant: assistant,
            now: now,
            calendar: calendar
        ))
    }

    /// «Удалить» as the card offered it.
    func delete(_ deletion: LastPhrase.Deletion) async {
        switch deletion {
        case let .fromPhone(clientId), let .stuck(clientId):
            await removeFromPhone(clientId)
        case let .onServer(items):
            deleting = true
            await records.delete(items)
            deleting = false
        }
    }

    /// A button of the assistant's answer (#896): the answer becomes what was done; «Отменить» (`undoing`) leaves no
    /// button behind. One tap at a time.
    func act(_ action: JSONValue, undoing: Bool = false) async {
        guard let capture = LastPhrase.shownCapture(in: state, marks: marks), let command = capture.reply?.assistant
        else { return }
        var progress = assistant?.clientId == capture.clientId
            ? assistant ?? LastPhrase.AssistantProgress(clientId: capture.clientId, reply: command)
            : LastPhrase.AssistantProgress(clientId: capture.clientId, reply: command)
        guard !progress.acting else { return }
        progress.acting = true
        progress.problem = nil
        assistant = progress
        let result = await apply(action)
        guard assistant?.clientId == capture.clientId else { return }
        progress.acting = false
        switch result {
        case let .success(answer):
            progress.answer = answer.answer
            progress.reply = undoing ? nil : CaptureAssistant(answer)
        case let .failure(failure):
            progress.problem = "Не получилось: \(failure.reason)."
        }
        assistant = progress
    }

    /// As the swipe «Удалить» on «Записать»: a phrase whose request went out meanwhile stays — the server may write it.
    private func removeFromPhone(_ clientId: UUID) async {
        guard state.captures.contains(where: { $0.clientId == clientId }) else { return }
        do {
            guard let capture = try await queue.remove(clientId) else {
                note = LastPhrase.Note(
                    clientId: clientId,
                    text: "Уже отправляется — удалить можно, когда запишется",
                    whileSending: true
                )
                return
            }
            let removed = LastPhraseMarks.Removed(
                text: capture.text,
                capturedAt: capture.capturedAt,
                mayBeOnServer: capture.mayBeOnServer
            )
            remember(LastPhraseMarks(clientId: clientId, removed: removed))
        } catch {
            note = LastPhrase.Note(clientId: clientId, text: "Не удалилось: \(error.localizedDescription)")
        }
    }

    /// The records of the card's phrase among those the server deleted or gave back.
    private func recordsChanged(_ change: RecordsChange) {
        guard let capture = LastPhrase.shownCapture(in: state, marks: marks), let reply = capture.reply else { return }
        let mine = Set(reply.records.map(\.id))
        // Marks of an older phrase go with the first change of this one
        var next = LastPhraseMarks(clientId: capture.clientId)
        if let marks, marks.clientId == capture.clientId {
            next = marks
        }
        switch change {
        case let .deleted(ids):
            let deleted = mine.intersection(ids)
            guard !deleted.isEmpty else { return }
            next.deleted.formUnion(deleted)
        case let .restored(ids):
            let restored = mine.intersection(ids)
            guard !restored.isEmpty else { return }
            next.deleted.subtract(restored)
        }
        remember(next)
    }

    private func remember(_ next: LastPhraseMarks) {
        marks = next
        memory.marks = next
    }

    /// A repeat after a lost answer names no account (FT-255): the names come from `GET /api/accounts`.
    private func askAccountNamesIfNeeded() {
        guard
            let capture = LastPhrase.shownCapture(in: state, marks: marks),
            namedAccounts != capture.clientId,
            !askingAccounts,
            let reply = capture.reply,
            reply.records.contains(where: { $0.accountName == nil && $0.accountId != nil })
        else { return }
        askingAccounts = true
        let clientId = capture.clientId
        Task { [accounts] in
            let list = await accounts()
            askingAccounts = false
            guard let list else { return }
            accountNames = Dictionary(list.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
            namedAccounts = clientId
        }
    }
}
