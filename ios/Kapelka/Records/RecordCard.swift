import Foundation
import Observation

/// The record card (#653, `TxnSheet.md`, boards «Карточка операции», «Карточка · правка суммы», «… · выбор категории»,
/// «… · выбор даты»): a tap on a row of «Записи» or of «Последние операции» on Home. Everything of the record changes
/// here — type, amount, category, account, date, note, «!» — as a draft: «Готово» puts the changed fields into the copy
/// and the queue as one edit (`RecordsList.update`), without a connection too; the queue sends it with `expected`.
/// «Отмена» leaves the record as it was. «Удалить операцию» deletes at once through the list, with «Вернуть» on its bar.
///
/// The rules are the Mini App's (`recordSheet.ts`): «Расход / Доход» clears the category, which is chosen next — the
/// type, its meaning and the category go together; another account takes its currency and keeps the number, offering
/// the converted amount.
@MainActor
@Observable
final class RecordCard: Identifiable {
    /// Where the card was opened: the tab it shows over.
    enum Place: Equatable, Sendable {
        case records
        case home
        /// A category's operations of «Аналитика» (#656).
        case analytics
        /// «Изменить» of the last phrase's card on «Записать» (#937).
        case capture
    }

    /// The screens of the card, pushed in its own navigation: no sheet over the sheet.
    enum Step: Hashable, Sendable {
        case amount, category, account, date, note
        /// «Разделить» (#720).
        case split
    }

    /// The draft: the record's fields as the card shows them.
    struct Draft: Equatable, Sendable {
        var type: Record.Kind
        var amountMinor: Int
        var currency: String
        /// `nil` after «Расход / Доход» until a category of the new type is chosen.
        var categoryId: String?
        var accountId: String?
        /// `YYYY-MM-DD`.
        var day: String
        var note: String
        var needsReview: Bool
    }

    /// The record's id: one card per record.
    let id: String
    let place: Place
    /// The screen the card opens on: a leading swipe «Категория» opens the choice at once.
    let firstStep: Step?
    /// The record as the copy showed it when the card opened, with the waiting edits laid over it.
    let record: Record
    private(set) var draft: Draft
    private(set) var recalculation: Recalculation?
    /// Why «Готово» did not go into the copy; the card stays open.
    private(set) var problem: String?
    private(set) var isSaving = false
    /// Why the record has «!» (FT-254); `nil` without it.
    private(set) var review: RecordReview?

    /// Counts the user's own choices: the card's light haptic follows them, not a type brought back by itself.
    private(set) var choices = 0

    private let list: RecordsList
    private let original: Draft
    /// «Повторить сегодня» is offered (#663): read once when the card opens, not in each drawing.
    let canRepeat: Bool
    /// «Всегда в эту категорию» (roadmap №4): `nil` — not pressed; the rule's category once the server took it.
    private(set) var ruleCategoryId: String?
    private(set) var isMakingRule = false

    init(record: Record, place: Place, firstStep: Step? = nil, list: RecordsList) {
        id = record.id
        canRepeat = list.canRepeat(record.id)
        self.place = place
        self.firstStep = firstStep
        self.record = record
        self.list = list
        original = Draft(
            type: record.type, amountMinor: record.amountMinor, currency: record.currency,
            categoryId: record.categoryId, accountId: record.accountId,
            day: RecordDays.day(of: record, calendar: list.calendar),
            note: record.description.trimmingCharacters(in: .whitespacesAndNewlines), needsReview: record.needsReview
        )
        draft = original
    }

    // MARK: What the card shows

    /// The card's title: the merchant, else «Операция» — «Расход / Доход» is the switch under it.
    var title: String {
        let merchant = record.merchant?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return merchant.isEmpty ? "Операция" : merchant
    }

    /// The merchant of an expense, for «Всегда «Кафе» для «KORZINKA»» (roadmap №4); `nil` — no rule offered.
    var ruleMerchant: String? {
        guard list.merchantRules != nil, draft.type == .expense, draft.categoryId != nil,
              let merchant = record.merchant?.trimmingCharacters(in: .whitespacesAndNewlines),
              merchant.contains(where: \.isLetter) else { return nil }
        return merchant
    }

    /// The rule says the category chosen now.
    var ruleMade: Bool { ruleCategoryId != nil && ruleCategoryId == draft.categoryId }

    /// «Всегда в эту категорию»: the next payments and statement rows of this merchant go to the chosen category.
    func makeRule() async {
        guard let merchant = ruleMerchant, let categoryId = draft.categoryId, let rules = list.merchantRules else { return }
        isMakingRule = true
        problem = nil
        switch await rules.put(merchant, categoryId) {
        case let .success(rule):
            ruleCategoryId = rule.categoryId
        case let .failure(failure):
            problem = "Правило не сохранилось: \(failure.reason)"
        }
        isMakingRule = false
    }

    /// Something differs from the record: «Отмена» asks nothing, a swipe down asks «Отменить правки?» (#664).
    var isChanged: Bool { draft != original }

    /// «Повторить сегодня» can be pressed now (#679): not while the card holds unsaved changes — they would be lost
    /// without a word, and the saved record, not the changes, is what is repeated. They wait for «Готово» or «Отмена».
    var repeatsNow: Bool { canRepeat && !isChanged }

    /// «Готово» saves: a category is chosen after «Расход / Доход».
    var canSave: Bool { draft.categoryId != nil || draft.type == original.type }

    /// «−145 000», the unit apart.
    var amountText: String {
        let body = MoneyText.format(minor: draft.amountMinor, currency: draft.currency)
        let number = String(body.dropLast(MoneyText.unit(draft.currency).count + 1))
        return (draft.type == .expense ? MoneyText.minus : "+") + number
    }

    var unit: String { MoneyText.unit(draft.currency) }

    var category: CopyCategory? {
        draft.categoryId.flatMap { id in allCategories.first { $0.id == id } }
    }

    /// Added by «Новая категория» (#711) and not in the copy yet: the copy takes them with its next synchronisation.
    private(set) var added: [CopyCategory] = []

    /// The copy's categories and the ones just added.
    var allCategories: [CopyCategory] {
        let copy = list.copyCategories
        return copy + added.filter { new in !copy.contains { $0.id == new.id } }
    }

    /// A category «Новая категория» added: listed until the copy has it.
    func took(_ category: CopyCategory) {
        guard !allCategories.contains(where: { $0.id == category.id }) else { return }
        added.append(category)
    }

    var account: CopyAccount? {
        draft.accountId.flatMap { id in list.copyAccounts.first { $0.id == id } }
    }

    /// «Сегодня, 14 октября».
    var dateTitle: String { RecordDays.title(ofDay: draft.day, now: list.today, calendar: list.calendar) }

    /// The day as a moment for the calendar: noon, so no clock change moves it.
    var dayDate: Date {
        let numbers = draft.day.split(separator: "-").compactMap { Int($0) }
        guard numbers.count == 3 else { return list.today }
        return list.calendar.date(from: DateComponents(year: numbers[0], month: numbers[1], day: numbers[2], hour: 12))
            ?? list.today
    }

    var today: Date { list.today }
    var yesterday: Date { list.calendar.date(byAdding: .day, value: -1, to: list.today) ?? list.today }

    /// The visible categories of the draft's type, and the record's own when it is hidden — never a list without it.
    var categories: [CopyCategory] {
        allCategories.filter { $0.type == draft.type && (!$0.isHidden || $0.id == record.categoryId) }
    }

    /// The visible accounts, and the record's own when it is hidden.
    var accounts: [CopyAccount] {
        list.copyAccounts.filter { !$0.isHidden || $0.id == record.accountId }
    }

    var usdRateMinor: Int? { list.usdRateMinor }

    /// «≈ 11,46 USD» under an amount; `nil` without a rate.
    func conversion(of minor: Int) -> String? {
        guard let rate = usdRateMinor, rate > 0 else { return nil }
        let converted = draft.currency == "UZS"
            ? MoneyText.format(minor: Recalculation.usdMinor(uzsMinor: minor, rateMinor: rate), currency: "USD")
            : MoneyText.format(minor: MoneyBook.uzsMinor(usdMinor: minor, rateMinor: rate), currency: "UZS")
        return "≈" + MoneyText.nonBreakingSpace + converted
    }

    /// VoiceOver names the sheet: «Операция: Кафе, −145 000 сум».
    var spoken: String {
        "Операция: \(category?.name ?? "без категории"), \(amountText) \(unit)"
    }

    // MARK: The draft

    /// «Расход / Доход»: the other type clears the category, chosen next; the record's own type brings it back.
    func chooseType(_ kind: Record.Kind) {
        guard kind != draft.type else { return }
        choices += 1
        draft.type = kind
        draft.categoryId = kind == original.type ? original.categoryId : nil
    }

    /// The choice of a category of the new type was left without one: the type and the category come back.
    func cancelTypeChange() {
        guard draft.categoryId == nil, draft.type != original.type else { return }
        draft.type = original.type
        draft.categoryId = original.categoryId
    }

    /// Another category chosen by hand answers the question (#657): «?» goes with it, in the same `PUT`.
    func chooseCategory(_ categoryId: String) {
        choices += 1
        draft.categoryId = categoryId
        if categoryId != original.categoryId {
            draft.needsReview = false
        }
    }

    /// The card a leading swipe «Категория» opened, nothing else changed yet: a category is the whole edit — saved at
    /// once and the card closes, as «Категория» of the context menu (`ios/UX.md`: 1–2 taps).
    var savesCategoryAtOnce: Bool { firstStep == .category && !isChanged }

    /// A category from the swipe: one edit and the card closes; otherwise it waits for «Готово».
    func chooseCategoryAndSave(_ categoryId: String) async {
        chooseCategory(categoryId)
        await save()
    }

    /// Another account: its currency, the number kept, the converted amount offered.
    func chooseAccount(_ accountId: String) {
        guard accountId != draft.accountId, let account = list.copyAccounts.first(where: { $0.id == accountId }) else {
            return
        }
        recalculation = Recalculation.after(
            move: draft.amountMinor, from: draft.currency, to: account.currency, offered: recalculation,
            usdRateMinor: usdRateMinor
        )
        choices += 1
        draft.accountId = accountId
        draft.currency = account.currency
    }

    /// «Пересчитать»: the converted amount becomes the draft's — not one over the server's limit.
    func applyRecalculation() {
        guard let recalculation, recalculation.amountMinor <= AmountEntry.maxMinor else { return }
        choices += 1
        draft.amountMinor = recalculation.amountMinor
        self.recalculation = nil
    }

    /// A new amount; it takes the offer to recalculate away. Zero or over the server's limit changes nothing.
    @discardableResult
    func setAmount(_ minor: Int) -> Bool {
        guard minor > 0, minor <= AmountEntry.maxMinor else { return false }
        if minor != draft.amountMinor {
            choices += 1
            draft.amountMinor = minor
            recalculation = nil
        }
        return true
    }

    func setDate(_ date: Date) {
        let parts = list.calendar.dateComponents([.year, .month, .day], from: date)
        let day = String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
        guard day != draft.day else { return }
        choices += 1
        draft.day = day
    }

    /// The note, trimmed; it may be cleared.
    func setNote(_ text: String) {
        let note = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard note != draft.note else { return }
        choices += 1
        draft.note = note
    }

    /// «Да, верно» (FT-254): «!» goes with «Готово».
    func confirmReview() {
        choices += 1
        draft.needsReview = false
    }

    // MARK: Saving

    /// The fields of the draft that differ from the record, as `PUT` names them. A new type carries its meaning
    /// (`semanticType`), as the Mini App's does.
    var changes: [EditField: EditValue] {
        var changes: [EditField: EditValue] = [:]
        if draft.type != original.type {
            changes[.type] = .string(draft.type.rawValue)
            changes[.semanticType] = .string(draft.type.rawValue)
        }
        if draft.amountMinor != original.amountMinor { changes[.amountMinor] = .int(draft.amountMinor) }
        if draft.currency != original.currency { changes[.currency] = .string(draft.currency) }
        if draft.accountId != original.accountId { changes[.accountId] = .string(draft.accountId ?? "") }
        if draft.categoryId != original.categoryId { changes[.categoryId] = .string(draft.categoryId ?? "") }
        if draft.day != original.day { changes[.date] = .string(draft.day) }
        if draft.note != original.note { changes[.description] = .string(draft.note) }
        if draft.needsReview != original.needsReview { changes[.needsReview] = .bool(draft.needsReview) }
        return changes
    }

    /// Why «!», read when the card opens.
    func load() async {
        if record.needsReview, review == nil {
            review = await list.review(of: id)
        }
    }

    /// «Готово»: one edit into the copy and the queue — on the lists and Home at once — and the card closes. A record
    /// gone meanwhile closes it too: the list says so on its bar. The copy could not take it — the card says why.
    func save() async {
        guard !isSaving, canSave else { return }
        guard isChanged else {
            close()
            return
        }
        isSaving = true
        problem = nil
        defer { isSaving = false }
        do {
            try await list.update(id, changes, seen: record.seenValues)
        } catch {
            guard error == .recordGone else {
                problem = "Не сохранил: \(error.reason)"
                return
            }
        }
        close()
    }

    /// «Удалить операцию»: the list deletes it — «Удалено · Вернуть» on its bar — and the card closes.
    func delete() async {
        close()
        await list.delete(id)
    }

    /// «Повторить сегодня» (#663): the record as it is saved written again today; the card closes, «Записано: …» with
    /// «Отменить» is on the list's bar. Off while the card holds changes (`repeatsNow`).
    /// «Разделить» (#720): parts go as records of their own, the record keeps the rest; the card closes.
    func split(_ parts: [SplitPart]) async -> Bool {
        guard repeatsNow else { return false }
        let done = await list.split(id, parts: parts)
        if done { close() }
        return done
    }

    func repeatToday() async {
        guard repeatsNow else { return }
        close()
        await list.repeatRecord(id)
    }

    /// «Отмена», «Готово» or «Отменить правки» after a swipe down.
    func close() {
        list.closeCard(id)
    }
}

extension Record {
    /// The fields as the card saw them when it opened (#664): `expected` of its edit. A synchronisation that changes
    /// the record while the card is open does not move them, so a field changed in both places is the server's
    /// conflict. The meaning (`semanticType`) is not on the screen's record: the copy's current one stands for it.
    var seenValues: [EditField: EditValue] {
        [
            .amountMinor: .int(amountMinor),
            .currency: .string(currency),
            .accountId: .string(accountId ?? ""),
            .type: .string(type.rawValue),
            .categoryId: .string(categoryId ?? ""),
            .needsReview: .bool(needsReview),
            .description: .string(description),
            .merchant: .string(merchant ?? ""),
            .date: .string(date),
        ]
    }
}
