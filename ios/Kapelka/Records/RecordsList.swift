import Foundation
import Observation

/// The tab «Записи» (FT-220; since #483 over the copy on the phone, `ios-offline-sync.md`, разделы 3–4): the whole
/// history by day from the copy with the waiting edits laid over it, so it is all there without a network. The tab
/// reads the copy again whenever it or the queue changes (`watch`, `queueChanged`) and asks the server for news when it
/// opens, when the app comes back with it open and on a pull — not more often than the synchronisation allows by
/// itself (`CopySync`).
///
/// Edits (FT-221, FT-254) go into the queue (`OfflineCopy`) and show at once: a swipe deletes with «Вернуть» on the bar,
/// the sheet changes the category, «Да, верно» takes «!» off. What the server did not do as asked comes back as a note
/// over the list (`RecordsNoteCard`): a conflict with the Mini App, with the way to the record and one tap to ask again,
/// or a refusal.
///
/// The search and the filters (#483) narrow the history as the Mini App's do — on the phone.
///
/// Without lags (#658, `ios/UX.md` «Без лагов»): the copy is read again only when its version changed, and the list is
/// built again only when its rows did — once per change, however many signals came for it. Building the rows and each
/// search run off the main thread (`RecordsIndex`, `OffMain`); typing waits `searchDelay` before it searches.
@MainActor
@Observable
final class RecordsList {
    /// What the tab shows instead of the list, or the list.
    enum Screen: Equatable {
        /// No copy yet: the first synchronisation is on its way.
        case loading
        /// No server address: «Настройки».
        case notConfigured
        case list
        /// The copy has no records.
        case empty
        /// The search or the filters found nothing: what was searched and the way out.
        case nothingFound(String)
        /// No session and no copy: the tab shows the sign-in (#454).
        case signedOut
        /// No copy, and why the server did not give one.
        case failed(RecordsFailure)
    }

    private(set) var days: [RecordDay] = []
    private(set) var screen: Screen = .loading
    /// What the line over the list says; the screen renders it with the clock (`caption(at:)`).
    private(set) var status: RecordsStatus?
    /// The row to scroll to, once (`scrolled`): a tap on «Записал: …» (FT-254) or «Показать» on a note.
    private(set) var scroll: RecordsScroll?
    /// The row lit for a second after the scroll.
    private(set) var highlighted: String?
    /// The search and the filters. Typing shows its result after `searchDelay`, a chip at once; the search runs off
    /// the main thread.
    var query = RecordsQuery() {
        didSet {
            if query != oldValue { queryChanged(typed: query.text != oldValue.text) }
        }
    }
    /// The copy holds a first synchronisation: the history can show without a session (#499). Set only when it changes,
    /// so the tabs are not drawn again with each read.
    private(set) var hasCopy = false
    /// The accounts of the account filter's menu.
    private(set) var accountChips: [AccountChip] = []
    /// The months of the month filter's menu (#817), newest first.
    private(set) var monthChips: [MonthChip] = []
    /// The menu of the category filter.
    private(set) var categoryGroups: [CategoryFilterGroup] = []
    /// «2 записи · −109 000 сум» while the search or a filter is on and found something.
    private(set) var summary: String?
    /// What the server did not do as asked, newest first.
    private(set) var notes: [RecordsNoteCard] = []
    /// «Удалено · Вернуть», or what went wrong with an edit, at the bottom for 5 s (`RecordsNoticeBar`).
    var notice: RecordsNotice? { bar.notice }
    /// The record card open now (#653), over «Записи» or Home (`RecordCard.place`); its own swipe down sets `nil`.
    var card: RecordCard?
    /// What the list deleted and gave back — a swipe or the card's «Удалить» (FT-252): the card on «Записать» shows its
    /// phrase's records as deleted, and as written again after «Вернуть».
    @ObservationIgnored var changed: @MainActor (RecordsChange) -> Void = { _ in }
    /// Which Apple Pay payments were looked at — an edit, «Ок» of «Проверить» (#657): a new payment leaves it. `nil` —
    /// none kept.
    @ObservationIgnored var reviewMemory: (any ReviewMemory)?
    /// «Отменить» after «Ок» put rows back in «Проверить»: Home reads again — a payment new again changes no copy.
    @ObservationIgnored var reviewUndone: @MainActor () async -> Void = {}
    /// The user confirmed an account for a record (#717): «Ок» of a record with «!», or another account chosen. The
    /// app links an Apple Pay payment's card to it (`AppModel`).
    @ObservationIgnored var accountConfirmed: @MainActor (Record, String) -> Void = { _, _ in }
    /// «Магазин → категория» on the server (roadmap №4): the card's «Всегда в эту категорию»; `nil` — not offered.
    @ObservationIgnored var merchantRules: MerchantRules?
    /// The marks of the edits of a payment running now (#679): a failed one takes back only a mark none of them kept.
    @ObservationIgnored private var seenHolds = SeenMarkHolds()

    private let copy: OfflineCopy
    private let now: @Sendable () -> Date
    let calendar: Calendar
    private let bar: RecordsNoticeBar
    /// What became of an edit, for the haptics (FT-251).
    private let feedback: @MainActor (FeedbackEvent) -> Void
    /// The queue's answer for a record written from this phone (FT-255): the guesses behind «!».
    private let answer: @Sendable (Record) async -> CapturedRecord?
    private let wait: @Sendable (Duration) async -> Void

    private var history = CopyHistory()
    /// The rows of `history`, worked out off the main thread.
    @ObservationIgnored private var index = RecordsIndex.empty
    /// The version the last read saw, while the copy is there: the same version is not read again.
    @ObservationIgnored private var version: CopyVersion?
    /// The reads run one after another; calls during one join it with one more pass after it.
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var readAgain = false
    /// The filter `days` show, and the search on its way to them: only the newest one is shown.
    @ObservationIgnored private var shownFilter = RecordsFilter(RecordsQuery())
    @ObservationIgnored private var searching: Task<Void, Never>?
    @ObservationIgnored private var searchNumber = 0
    /// How many times the rows were built from a read, and how many searches ran (the tests count them).
    @ObservationIgnored private(set) var builds = 0
    @ObservationIgnored private(set) var searches = 0
    /// What the tests see of the work off the main thread.
    @ObservationIgnored private let probe: OffMainProbe?
    /// The copy was read at least once.
    private var loaded = false
    /// Why the last synchronisation the list asked for did not bring the copy up to the server.
    private var syncProblem: RecordsFailure?
    /// Bumped when the session ends or another begins (`forget`, #467): a read or a synchronisation from before is
    /// dropped.
    private var session = 0
    private var isOnScreen = false
    /// The refresh running now; calls during it join it with one more pass after it.
    private var refreshing: Task<Void, Never>?
    private var refreshAgain = false
    private var pullAgain = false
    /// A refresh that is not a pull runs: «Обновляю…».
    private var showsRefreshing = false
    /// The record a tap asked for: shown once the refresh on its way is over.
    private var revealing: String?
    private var scrollCount = 0
    /// The last delete started: only its answer offers «Вернуть».
    private var lastDelete = 0

    /// The highlight of a row a tap scrolled to.
    static let highlightTime: Duration = .seconds(1)
    /// Typing settles for this long before the history is searched (#658).
    static let searchDelay: Duration = .milliseconds(200)

    /// `keepsNotices`: VoiceOver is on — the bar stays until it is closed or another edit starts.
    init(
        copy: OfflineCopy,
        now: @escaping @Sendable () -> Date = { Date() },
        calendar: Calendar = .current,
        wait: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) },
        keepsNotices: @escaping @MainActor () -> Bool = { false },
        feedback: @escaping @MainActor (FeedbackEvent) -> Void = { _ in },
        answer: @escaping @Sendable (Record) async -> CapturedRecord? = { _ in nil },
        probe: OffMainProbe? = nil
    ) {
        self.copy = copy
        self.now = now
        self.calendar = calendar
        bar = RecordsNoticeBar(wait: wait, keepsOpen: keepsNotices)
        self.feedback = feedback
        self.answer = answer
        self.wait = wait
        self.probe = probe
    }

    /// The line over the list at this moment: «Обновляю…», «Обновлено 5 мин назад», «Нет связи · обновлено в 14:32».
    func caption(at moment: Date) -> String? {
        RecordsCaption.text(status, now: moment, calendar: calendar)
    }

    /// The record behind a row.
    func record(id: String) -> Record? {
        index.record(id: id)
    }

    /// The chosen category's name for its chip; `nil` — «Категория».
    var chosenCategory: String? {
        query.categoryId.flatMap { id in history.categories.first { $0.id == id }?.name }
    }

    /// The chosen account's name for its chip; `nil` — «Счёт».
    var chosenAccount: String? {
        query.accountId.flatMap { id in accountChips.first { $0.id == id }?.name }
    }

    /// The chosen month for its chip, «Декабрь 2026»; `nil` — «Месяц».
    var chosenMonth: String? {
        query.month.flatMap(RecordsFilters.monthTitle)
    }

    /// The search and the filters off.
    func resetQuery() {
        query = RecordsQuery()
    }

    // MARK: Reading the copy

    /// Reads the copy again after each of its changes — a page, a phrase's records, an answer, an erase — for as long
    /// as the app runs.
    func watch() async {
        for await _ in await copy.changes() {
            await reload()
        }
    }

    /// The queue changed: an operation added or answered, a note. Read again.
    func queueChanged() async {
        await reload()
    }

    /// One read of the copy with the waiting operations over it. When it returns, a read that began after the call
    /// is on screen. Reads go one at a time: calls during one wait for it and one more pass after it.
    func reload() async {
        readAgain = true
        if let reading {
            return await reading.value
        }
        let run = Task {
            while readAgain {
                readAgain = false
                await readOnce()
            }
            reading = nil
        }
        reading = run
        await run.value
    }

    private func readOnce() async {
        let session = session
        let version = await copy.version()
        guard session == self.session else { return }
        let sameDay = index.today == RecordsIndex.day(of: now(), calendar: calendar)
        // Nothing changed since the last read, and the day is the same: the screen is as it would be
        if loaded, version == self.version, sameDay { return }
        // A synchronisation without news (#659): only its moment is new — the line over the list, not the rows
        if loaded, sameDay, let seen = self.version, version.sameRows(as: seen) {
            self.version = version
            history.meta = version.meta
            updateScreen()
            return
        }
        let read = await copy.history()
        guard session == self.session else { return }
        let base = loaded ? history : nil
        let (now, calendar, probe, today) = (now(), calendar, probe, index.today)
        let built = await OffMain.run(probe) { () -> RecordsIndex? in
            guard let base, base.listsTheSame(as: read), today == RecordsIndex.day(of: now, calendar: calendar) else {
                return RecordsIndex.build(read, now: now, calendar: calendar)
            }
            return nil
        }
        guard session == self.session else { return }
        // A copy that could not be read yet (before the first unlock) reads as none: it is read again next time
        self.version = read.meta.hasCopy ? version : nil
        history = read
        loaded = true
        if let built {
            index = built
            builds += 1
            showQuery(typed: false)
            await searchSettled()
        }
        updateScreen()
    }

    /// `true` when the tab just opened in the active app, or the app came back to it: then the screen starts a
    /// refresh (`startRefresh`). Off screen nothing is asked. Synchronous, so the screen's changes land in their order.
    func setOnScreen(_ onScreen: Bool) -> Bool {
        let opened = onScreen && !isOnScreen
        isOnScreen = onScreen
        return opened
    }

    /// The copy as it is, then the news from the server. A call while a refresh runs waits for it and one more pass
    /// after it. `pulled`: the pull shows the system's indicator and asks the server whatever the time since the last
    /// synchronisation; any other refresh says «Обновляю…».
    func refresh(pulled: Bool = false) async {
        await run(pulled: pulled).value
    }

    /// The same, started at once: a tap on a notification asks for its record right after, and the record waits for
    /// this refresh (`reveal`). The screen does not wait for it; a test does, through the run returned (#284).
    @discardableResult
    func startRefresh() -> Task<Void, Never> {
        run(pulled: false)
    }

    private func run(pulled: Bool) -> Task<Void, Never> {
        refreshAgain = true
        pullAgain = pullAgain || pulled
        if !pulled, !showsRefreshing {
            showsRefreshing = true
            updateScreen()
        }
        if let refreshing {
            return refreshing
        }
        let run = Task {
            while refreshAgain {
                refreshAgain = false
                let pull = pullAgain
                pullAgain = false
                await refreshOnce(pull: pull)
            }
            // The last check and this run in one turn of the main actor: no call slips in between
            refreshing = nil
            showsRefreshing = false
            updateScreen()
            finishReveal()
        }
        refreshing = run
        return run
    }

    private func refreshOnce(pull: Bool) async {
        let session = session
        await reload()
        // Without a copy the tab needs an answer: the server is asked whatever the time since the last synchronisation
        let result = if pull {
            await copy.refresh()
        } else {
            await copy.sync.sync(history.meta.hasCopy ? .automatic : .pull)
        }
        guard session == self.session else { return }
        switch result {
        case .synced: syncProblem = nil
        case .skipped: break
        case let .failed(failure): syncProblem = Self.failure(failure)
        }
        // A synchronisation that brought nothing leaves the version as it was: the read stops at it, the line over the
        // list still says what the synchronisation did
        await reload()
        updateScreen()
    }

    /// The session ended, or another began (#467): nothing of the account before stays on screen — the next read is
    /// of the copy as it is now.
    func forget() {
        session += 1
        history = CopyHistory()
        index = .empty
        version = nil
        loaded = false
        syncProblem = nil
        revealing = nil
        scroll = nil
        highlighted = nil
        card = nil
        bar.dismiss()
        query = RecordsQuery()
        showQuery(typed: false)
    }

    /// «Стереть записи с телефона» in the settings while signed out (#508): the copy and the session's operations go,
    /// as on «Выйти» (`OfflineCopy.signedOut`); the queue's phrases and payments, the token and the address stay. The
    /// tab drops what it shows and becomes the sign-in.
    func eraseCopy() async {
        await copy.signedOut()
        forget()
    }

    // MARK: To a record (FT-254)

    /// A tap on «Записал: …» or «Показать» on a note: the list scrolls to the record and lights it for a second. A
    /// refresh on its way comes first — the record may be new; off screen the tab's own refresh does. A record the
    /// search or a filter hides takes them off; one not in the history opens the tab at the top.
    func reveal(_ id: String) {
        revealing = id
        if refreshing == nil, isOnScreen, loaded {
            finishReveal()
        }
    }

    /// The screen scrolled: the same request is not applied again.
    func scrolled(_ number: Int) {
        if scroll?.number == number {
            scroll = nil
        }
    }

    private func finishReveal() {
        guard let id = revealing else { return }
        revealing = nil
        scrollCount += 1
        let number = scrollCount
        // A search still on its way may hide it too: the whole history is shown at once
        if record(id: id) != nil, searching != nil || !isShown(id) {
            query = RecordsQuery()
        }
        let shown = isShown(id)
        scroll = RecordsScroll(number: number, target: shown ? .record(id) : .top)
        highlighted = shown ? id : nil
        guard shown else { return }
        Task { [wait] in
            await wait(Self.highlightTime)
            // A later tap keeps its own second
            if scrollCount == number {
                highlighted = nil
            }
        }
    }

    private func isShown(_ id: String) -> Bool {
        days.contains { $0.rows.contains { $0.id == id } }
    }

    // MARK: Edits (FT-221)

    /// The swipe. The row goes at once — the deletion waits in the queue — and «Удалено · Вернуть» stays for 5 s. A
    /// delete while the bar is up takes the bar over: the record before stays deleted.
    func delete(_ id: String) async {
        let title = record(id: id).map(RecordDays.title(of:)) ?? ""
        await delete([RecordsNotice.Item(id: id, title: title)])
    }

    /// «Удалить» on the card of «Записать» (FT-252): every record of a phrase, as the swipe deletes one. One bar
    /// «Удалено N · Вернуть» for those deleted; one that could not be is named on it and stays.
    func delete(_ items: [RecordsNotice.Item]) async {
        guard !items.isEmpty else { return }
        lastDelete += 1
        let started = lastDelete
        bar.takeOver()
        var deletedNow: [RecordsNotice.Item] = []
        var gone = false
        var failed: [(item: RecordsNotice.Item, failure: RecordsFailure)] = []
        for item in items {
            do {
                try await copy.delete(item.id)
                deletedNow.append(item)
            } catch {
                let failure = editFailure(error)
                if failure == .recordGone {
                    gone = true
                } else {
                    failed.append((item, failure))
                }
            }
        }
        await reload()
        let off = items.filter { item in !failed.contains { $0.item == item } }
        if !off.isEmpty {
            changed(.deleted(off.map(\.id)))
        }
        let latest = started == lastDelete
        if latest, !deletedNow.isEmpty {
            bar.offerUndo(RecordsNotice.Undo(items: deletedNow))
        }
        guard let message = Self.deleteMessage(failed: failed, gone: gone, alone: latest && off.isEmpty) else {
            return
        }
        bar.say(message)
        feedback(.editFailed)
    }

    /// What the bar says about a delete that did not all go: the reason when nothing else happened and it is the
    /// latest delete, otherwise the records named.
    private static func deleteMessage(
        failed: [(item: RecordsNotice.Item, failure: RecordsFailure)],
        gone: Bool,
        alone: Bool
    ) -> String? {
        guard let first = failed.first else {
            return gone ? RecordsFailure.recordGone.message : nil
        }
        if alone { return first.failure.message }
        return "Не удалил \(RecordsNotice.Undo(items: failed.map(\.item)).what) — \(first.failure.reason)"
    }

    /// «Вернуть» on the bar: the deletions still waiting in the queue are taken off it, those sent already are undone
    /// by «Вернуть» of the server — either way the records are back at once.
    func restoreDeleted() async {
        guard let undo = notice?.undo, bar.startRestoring(undo.ids) else { return }
        var restored: [String] = []
        var gone = false
        var failed: [(item: RecordsNotice.Item, failure: RecordsFailure)] = []
        for item in undo.items {
            do {
                try await copy.restore(item.id)
                restored.append(item.id)
            } catch {
                let failure = editFailure(error)
                if failure == .recordGone {
                    gone = true
                } else {
                    failed.append((item, failure))
                }
            }
        }
        await reload()
        if !restored.isEmpty {
            changed(.restored(restored))
        }
        if let first = failed.first {
            let left = failed.map(\.item)
            bar.restoreFailed(left, message: "Не вернул \(RecordsNotice.Undo(items: left).what) — \(first.failure.reason)")
            feedback(.editFailed)
        } else if gone {
            bar.restoreGone(undo.ids, message: RecordsFailure.recordGone.message)
            feedback(.editFailed)
        } else {
            bar.restored(undo.ids)
            feedback(.editSaved)
        }
    }

    /// A quick chip or «Повторить» went into the queue (#655, #663): the list read again, so the record is on it when
    /// the bar says «Записано: Кофе · 25 000 сум» with «Отменить» — over any delete's bar. One way for both (#679).
    func wrote(_ capture: Capture) async {
        await reload()
        bar.offerWritten(RecordsNotice.Written(clientId: capture.clientId, line: capture.record?.line ?? capture.text))
    }

    /// «Повторить» is offered for the record (#663): it can be written again today as it is (`RecordRepeat`).
    func canRepeat(_ id: String) -> Bool {
        repeated(id) != nil
    }

    /// «Повторить» from a row's menu or the card (#663): the same record today, through the queue as a quick chip —
    /// in the list and the balances at once, «Записано: …» with «Отменить» on the bar, sent with a connection.
    func repeatRecord(_ id: String) async {
        guard let ready = repeated(id) else { return }
        do {
            let capture = try await copy.write(ready)
            feedback(.editSaved)
            await wrote(capture)
        } catch {
            bar.takeOver()
            bar.say("Не повторил: \(editFailure(error).reason)")
            feedback(.editFailed)
        }
    }

    /// «Разделить» (#720): the record keeps what is left in its category; each part becomes a record of its own on the
    /// record's day, account, note and merchant — through the queue, as «Повторить». `false` — nothing was changed.
    func split(_ id: String, parts: [SplitPart]) async -> Bool {
        guard let stored = history.all[id], let base = repeated(id), !parts.isEmpty else { return false }
        let rest = stored.amountMinor - parts.reduce(0) { $0 + $1.amountMinor }
        guard rest > 0, parts.allSatisfy({ $0.amountMinor > 0 }) else { return false }
        do {
            // As the card's own change of the amount: what the copy showed goes as seen
            let seen = record(id: id)?.seenValues ?? [.amountMinor: .int(stored.amountMinor)]
            try await edit(id, [.amountMinor: .int(rest)], seen: seen)
        } catch {
            bar.takeOver()
            bar.say("Не разделил: \(error.reason)")
            feedback(.editFailed)
            return false
        }
        var written = 0
        for part in parts {
            let name = history.categories.first { $0.id == part.categoryId }?.name ?? base.categoryName
            let ready = ReadyRecord(
                amountMinor: part.amountMinor, currency: base.currency, type: base.type, categoryId: part.categoryId,
                note: base.note, accountId: base.accountId, categoryName: name, merchant: base.merchant,
                date: String(stored.date.prefix(10))
            )
            if (try? await copy.write(ready)) != nil { written += 1 }
        }
        feedback(written == parts.count ? .editSaved : .editFailed)
        bar.takeOver()
        bar.say(written == parts.count
                ? "Разделил на \(parts.count + 1) части"
                : "Разделил не всё: \(parts.count - written) из \(parts.count) не записались — добавьте их вручную")
        return true
    }

    private func repeated(_ id: String) -> ReadyRecord? {
        history.all[id].flatMap { RecordRepeat.ready($0, categories: history.categories, accounts: history.accounts) }
    }

    /// A chip that could not be kept on the phone (#655): the bar says why.
    func notWritten(_ message: String) {
        bar.takeOver()
        bar.say(message)
    }

    /// «Отменить» on the bar of a chip: still waiting, it leaves the queue; written already, its record is deleted —
    /// either way it is off the screen at once.
    func undoWritten() async {
        guard let written = notice?.written, bar.startUndoingWrite(written.clientId) else { return }
        do {
            try await copy.unwrite(written.clientId)
            await reload()
            bar.dismiss()
            feedback(.editSaved)
        } catch {
            await reload()
            bar.say("Не отменил: \(editFailure(error).reason)")
            feedback(.editFailed)
        }
    }

    /// «Отменить» after «Ок» in «Проверить» (UI/UX audit 2026-12): «!» goes back on the records that had it, a new
    /// payment is new again on this phone. The card linked to its account by «Ок» (#717) stays linked.
    func undoConfirmed() async {
        guard let confirmed = bar.startUndoingConfirmed() else { return }
        var failure: RecordsFailure?
        for item in confirmed.items {
            if item.wasFlagged {
                do {
                    try await copy.edit(item.id, [.needsReview: .bool(true)], seen: [.needsReview: .bool(false)])
                } catch {
                    let reason = editFailure(error)
                    if reason != .recordGone { failure = reason }
                }
            } else {
                reviewMemory?.forget(item.id)
            }
        }
        await reload()
        await reviewUndone()
        bar.dismiss()
        if let failure {
            bar.say("Не отменил: \(failure.reason)")
            feedback(.editFailed)
        } else {
            feedback(.editSaved)
        }
    }

    /// VoiceOver closes the bar that does not go by itself.
    func dismissNotice() {
        bar.dismiss()
    }

    /// A tap on a row of «Записи» or of Home: the record card (#653).
    func openCard(for id: String, place: RecordCard.Place = .records, step: RecordCard.Step? = nil) {
        card = record(id: id).map { RecordCard(record: $0, place: place, firstStep: step, list: self) }
    }

    /// Closes the card of this record only: a late answer never closes one opened since for another row.
    func closeCard(_ id: String) {
        if card?.id == id {
            card = nil
        }
    }

    /// The copy's categories and accounts, hidden ones too, and the rate in effect: what the card offers.
    var copyCategories: [CopyCategory] { history.categories }
    var copyAccounts: [CopyAccount] { history.accounts }
    var usdRateMinor: Int? { history.usdRateMinor }

    /// Today, for the card's calendar.
    var today: Date { now() }

    /// The visible categories of a record's type, for «Категория» of its context menu: its own hidden one too.
    func categoryChoices(for id: String) -> [CopyCategory] {
        guard let record = record(id: id) else { return [] }
        return history.categories.filter { $0.type == record.type && (!$0.isHidden || $0.id == record.categoryId) }
    }

    /// A category from a row's context menu: as the card's, one edit into the queue. Why it did not go — on the bar.
    func chooseCategory(_ categoryId: String, of id: String) async {
        guard let record = record(id: id), record.categoryId != categoryId else { return }
        // A category chosen by hand answers the question (#657): «?» goes in the same `PUT`
        var changes: [EditField: EditValue] = [.categoryId: .string(categoryId)]
        if record.needsReview { changes[.needsReview] = .bool(false) }
        do {
            try await edit(id, changes)
        } catch {
            if error != .recordGone {
                bar.say(error.message)
            }
        }
    }

    /// «Категория для всех» of «Проверить» (roadmap №3): every record of a merchant into one category — «?» goes too,
    /// one already there is only confirmed — and, with `merchant`, the rule «магазин → категория» for the next ones
    /// (roadmap №4). The bar says how many and whether the rule went.
    func chooseCategoryForAll(_ categoryId: String, ids: [String], merchant: String?) async {
        for id in ids {
            guard let record = record(id: id) else { continue }
            if record.categoryId == categoryId {
                await confirmReview(id)
            } else {
                await chooseCategory(categoryId, of: id)
                markPaymentSeen(id)
            }
        }
        let name = history.categories.first { $0.id == categoryId }?.name ?? "категорию"
        var message = "«\(name)» — \(WrittenText.records(ids.count))"
        if let merchant, let merchantRules {
            switch await merchantRules.put(merchant, categoryId) {
            case .success: message += ". Новые оплаты «\(merchant)» пойдут туда же"
            case let .failure(failure): message += ". Правило не сохранилось: \(failure.reason)"
            }
        }
        bar.say(message)
    }

    /// One change of the card, shown at once and sent by the queue; `seen` — the record as the card saw it (#664).
    /// A word on the bar from outside the list: a card that learned its account (#717).
    func say(_ message: String) {
        bar.say(message)
    }

    func update(
        _ id: String, _ changes: [EditField: EditValue], seen: [EditField: EditValue] = [:]
    ) async throws(RecordsFailure) {
        let before = record(id: id)
        try await edit(id, changes, seen: seen)
        // An Apple Pay payment's account chosen by hand: its card learns it (#717)
        if let before, case let .string(accountId)? = changes[.accountId], !accountId.isEmpty {
            accountConfirmed(before, accountId)
        }
    }

    // MARK: «!» (FT-254)

    /// «Ок» of «Проверить» (#657): «?» goes as «Да, верно» of the card takes it off — one edit into the queue, without
    /// a connection too; a payment without it is only marked looked at.
    func confirmReview(_ id: String) async {
        guard let record = record(id: id) else { return }
        guard record.needsReview else {
            markPaymentSeen(id)
            feedback(.editSaved)
            bar.offerConfirmed(.init(id: id, wasFlagged: false))
            return
        }
        do {
            try await edit(id, [.needsReview: .bool(false)], seen: [.needsReview: .bool(true)])
            // «Ок» of a payment whose account was guessed: the account is right, its card learns it (#717)
            if let accountId = record.accountId { accountConfirmed(record, accountId) }
            bar.offerConfirmed(.init(id: id, wasFlagged: true))
        } catch {
            if error != .recordGone {
                bar.say(error.message)
            }
        }
    }

    /// Why the record has «!»: the general phrase, and the queue's guesses under it while the record is as written.
    func review(of id: String) async -> RecordReview {
        guard let record = record(id: id) else { return RecordReview(assumed: []) }
        return RecordReview.of(record, answer: await answer(record))
    }

    /// Only an Apple Pay payment is kept as looked at (#674): «Проверить» reads nothing else from the memory, and the
    /// rest would only push payments out of its limit. `true` — marked now, not before.
    @discardableResult
    private func markPaymentSeen(_ id: String) -> Bool {
        guard record(id: id)?.source == HomeReview.applePay else { return false }
        return reviewMemory?.markSeen(id) ?? false
    }

    /// One edit of a record into the queue: on screen at once. A record gone meanwhile leaves the list with a word on
    /// the bar.
    private func edit(
        _ id: String, _ changes: [EditField: EditValue], seen: [EditField: EditValue] = [:]
    ) async throws(RecordsFailure) {
        // Before the copy changes, so Home's read for the change sees the payment looked at; taken back below should
        // the edit not go: only an edit in the queue counts (#674) — another edit of it that went in keeps it (#679)
        seenHolds.begin(id, placed: markPaymentSeen(id))
        do {
            try await copy.edit(id, changes, seen: seen)
        } catch {
            if seenHolds.end(id, wentIn: false) {
                reviewMemory?.forget(id)
            }
            let failure = editFailure(error)
            feedback(.editFailed)
            if failure == .recordGone {
                await reload()
                changed(.deleted([id]))
                bar.say(failure.message)
            }
            throw failure
        }
        _ = seenHolds.end(id, wentIn: true)
        await reload()
        feedback(.editSaved)
    }

    // MARK: Notes (#483)

    /// «Показать» on a note: to its record.
    func showNote(_ id: UUID) {
        guard let note = notes.first(where: { $0.id == id }) else { return }
        reveal(note.recordId)
    }

    /// «Поставить «Кафе»» on a conflict's note: the phone's edit again, over what the server kept — one tap.
    func retryNote(_ id: UUID) async {
        guard
            let note = history.notes.first(where: { $0.id == id }),
            let changes = RecordsNotes.retryChanges(note)
        else { return }
        do {
            try await edit(note.recordId, changes)
        } catch {
            if error != .recordGone {
                bar.say(error.message)
            }
            return
        }
        await copy.queue.dismissNote(id)
        await reload()
    }

    /// «Закрыть» on a note.
    func dismissNote(_ id: UUID) async {
        await copy.queue.dismissNote(id)
        await reload()
    }

    // MARK: Building the screen

    /// The query changed: the whole history at once without one, otherwise a search off the main thread — after
    /// `searchDelay` while typing. A change that searches the same (a space) shows what is shown.
    private func queryChanged(typed: Bool) {
        if RecordsFilter(query) == shownFilter, searching == nil {
            updateScreen()
            return
        }
        showQuery(typed: typed)
    }

    /// The current query over the current rows: the whole history at once, a search when it ends.
    private func showQuery(typed: Bool) {
        searchNumber += 1
        let number = searchNumber
        let filter = RecordsFilter(query)
        guard !filter.isEmpty else {
            searching = nil
            show(RecordsFound(filter: filter, days: index.allDays, summary: nil))
            return
        }
        let (index, now, calendar, probe, wait) = (index, now(), calendar, probe, wait)
        // The search before is not needed any more: its wait ends, and its work stops between records
        searching?.cancel()
        searching = Task {
            if typed {
                await wait(Self.searchDelay)
                guard number == searchNumber else { return }
            }
            let found = await OffMain.run(probe) { index.found(filter, now: now, calendar: calendar) }
            guard number == searchNumber, let found else { return }
            searches += 1
            searching = nil
            show(found)
        }
    }

    private func show(_ found: RecordsFound) {
        shownFilter = found.filter
        days = found.days
        summary = found.summary
        updateScreen()
    }

    /// The search on its way, if any, has shown its result — or given way to a newer one that has.
    func searchSettled() async {
        while let searching {
            await searching.value
            if self.searching == searching { return }
        }
    }

    /// Everything but the rows: cheap, from the read as it is. A value is set only when it changed, so the screen is
    /// not drawn again for nothing.
    private func updateScreen() {
        let names = Dictionary(history.accounts.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        update(\.hasCopy, loaded && history.meta.hasCopy)
        update(\.accountChips, RecordsFilters.accountChips(history.accounts, chosen: query.accountId))
        update(\.monthChips, RecordsFilters.monthChips(index.months))
        update(\.categoryGroups, RecordsFilters.categoryGroups(history.categories))
        update(\.notes, RecordsNotes.cards(history))
        update(\.status, Self.status(
            refreshing: showsRefreshing,
            problem: syncProblem,
            updatedAt: history.meta.syncedAt,
            hasCopy: history.meta.hasCopy
        ))
        update(\.screen, screenNow(found: !days.isEmpty, names: names))
    }

    private func update<Value: Equatable>(_ property: ReferenceWritableKeyPath<RecordsList, Value>, _ value: Value) {
        if self[keyPath: property] != value {
            self[keyPath: property] = value
        }
    }

    private func screenNow(found: Bool, names: [String: String]) -> Screen {
        if syncProblem == .notConfigured { return .notConfigured }
        guard history.meta.hasCopy else {
            switch syncProblem {
            case nil: return .loading
            case .signedOut?: return .signedOut
            case let problem?: return .failed(problem)
            }
        }
        if history.records.isEmpty { return .empty }
        guard found else {
            return .nothingFound(RecordsFilters.nothingFound(
                text: query.text,
                category: chosenCategory,
                account: query.accountId.flatMap { names[$0] },
                month: chosenMonth
            ))
        }
        return .list
    }

    private static func status(refreshing: Bool, problem: RecordsFailure?, updatedAt: Date?, hasCopy: Bool) -> RecordsStatus? {
        if refreshing { return .refreshing }
        guard hasCopy else { return nil }
        if let problem { return .stale(problem, updatedAt: updatedAt) }
        return updatedAt.map(RecordsStatus.updated)
    }

    /// The synchronisation's reasons in the words of «Записи».
    static func failure(_ failure: SyncFailure) -> RecordsFailure {
        switch failure {
        case .notConfigured: .notConfigured
        case .signedOut: .signedOut
        // The session's account is learnt right after the sign-in: the next try has it
        case .noAccount: .later(.noAnswer)
        // A server from before `/api/sync`: it gives no copy
        case .unsupported, .refused: .refused
        case let .later(wait): .later(wait)
        case .busy: .later(.busy)
        case .store: .copyUnavailable
        }
    }

    /// Why an edit of the copy was not put in the queue, in the words of «Записи». No copy yet — the card on «Записать»
    /// may ask before the first synchronisation, or with a server from before `/api/sync`: why the synchronisation did
    /// not give one, when the list knows it, not «сервер не ответил».
    private func editFailure(_ failure: CopyEditFailure) -> RecordsFailure {
        switch failure {
        // Not in the copy, or deleted or archived meanwhile: the server would answer 404 (#491)
        case .notInCopy, .notEditable: .recordGone
        case .noCopy: syncProblem ?? .noCopy
        case .unavailable: .copyUnavailable
        }
    }
}

/// A change the list made to records (FT-252), in the order of the records asked for.
enum RecordsChange: Equatable, Sendable {
    /// Deleted now, or found deleted already.
    case deleted([String])
    /// Back after «Вернуть».
    case restored([String])
}

/// A scroll the screen applies once: to a record, or to the top when the record is not in the history.
struct RecordsScroll: Equatable, Sendable {
    enum Target: Equatable, Sendable {
        case record(String)
        case top
    }

    /// New for each tap: the same record twice scrolls twice.
    let number: Int
    let target: Target
}
