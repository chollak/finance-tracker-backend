import Foundation
import Testing
@testable import Kapelka

/// The record card (#653): a draft of every field, «Готово» — one edit into the copy and the queue with `expected`,
/// without a network too; the queue joins it with an edit not sent yet; a conflict becomes the history's note.
@MainActor
@Suite("Карточка записи: правка суммы, даты, счёта, заметки (#653)")
struct RecordCardTests {
    private func seeded(
        edits: [FakeTransport.Reply] = [],
        records: [CopyRecord] = [CopyFixtures.record("rec-1", seq: 0), CopyFixtures.record("rec-2", seq: 0, description: "такси")],
        feedback: Events = Events(),
        dollars: Bool = false
    ) async throws -> (OfflineHarness, RecordsList) {
        let harness = try OfflineHarness(edits: edits)
        if dollars {
            await harness.server.putAccount("acc-usd", name: "Доллары", currency: "USD")
        }
        try await harness.seeded(records)
        let list = harness.makeList(calendar: Self.tashkent, feedback: { feedback.add($0) })
        await list.reload()
        return (harness, list)
    }

    private static var tashkent: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tashkent")!
        return calendar
    }

    private func card(_ list: RecordsList, _ id: String = "rec-1", step: RecordCard.Step? = nil) throws -> RecordCard {
        list.openCard(for: id, step: step)
        return try #require(list.card)
    }

    // MARK: The draft

    @Test("карточка показывает запись; без правок «Готово» закрывает, ничего не ставя в очередь")
    func showsRecord() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)

        #expect(card.amountText == "\u{2212}25\u{00A0}000")
        #expect(card.unit == "сум")
        #expect(card.category?.name == "Продукты")
        #expect(card.account?.name == "Карта")
        #expect(card.draft.note == "кофе")
        #expect(card.dateTitle == "Вторник, 1 декабря")
        #expect(card.categories.map(\.name) == ["Кафе", "Продукты"])
        #expect(!card.isChanged)

        await card.save()

        #expect(list.card == nil)
        #expect(await harness.queue.state().operations.isEmpty)
    }

    @Test("сумма, дата и заметка без связи — одна правка в очереди с expected по группам; строка и итог дня сразу новые")
    func editOffline() async throws {
        let feedback = Events()
        let (harness, list) = try await seeded(feedback: feedback)
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)

        #expect(card.setAmount(3_000_000))
        card.setDate(Self.day("2026-11-30"))
        card.setNote("  латте  ")
        #expect(card.isChanged)
        await card.save()

        #expect(list.card == nil)
        #expect(feedback.events == [.editSaved])
        let record = try #require(list.record(id: "rec-1"))
        #expect(record.amountMinor == 3_000_000)
        #expect(record.date == "2026-11-30")
        #expect(record.description == "латте")
        #expect(list.days.map(\.id) == ["2026-12-01", "2026-11-30"])
        #expect(list.days.last?.total?.text == "\u{2212}30\u{00A0}000\u{00A0}сум")

        let operations = await harness.queue.state().operations
        #expect(operations.count == 1)
        guard case let .edit(edit)? = operations.first?.action else {
            Issue.record("not an edit")
            return
        }
        #expect(Set(edit.changes.keys) == [.amountMinor, .date, .description])
        #expect(Set(edit.expected.keys) == [.amountMinor, .currency, .accountId, .date, .description])
        #expect(edit.expected[.amountMinor] == .int(2_500_000))
    }

    @Test("со связью — PUT с полями и expected; ответ сервера ложится в копию")
    func editSent() async throws {
        let answer = CopyFixtures.record("rec-1", seq: 0, amountMinor: 3_000_000)
        let (harness, list) = try await seeded(edits: [OperationReply.record(answer)])
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)
        card.setAmount(3_000_000)
        await card.save()

        await harness.queue.flush()

        #expect(await harness.sentRoutes() == ["PUT /api/transactions/rec-1"])
        let body = try #require(try await harness.sentBodies().first)
        #expect(body["amountMinor"] as? Int == 3_000_000)
        let expected = try #require(body["expected"] as? [String: Any])
        #expect(expected["amountMinor"] as? Int == 2_500_000)
        #expect(try await harness.store.record("rec-1")?.amountMinor == 3_000_000)
        #expect(await harness.queue.state().operations.isEmpty)
    }

    @Test("две правки карточки до отправки — одна операция: значения последней, expected первой")
    func editsMerge() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        var card = try card(list)
        card.setAmount(3_000_000)
        await card.save()
        card = try self.card(list)
        card.setAmount(4_000_000)
        card.setNote("латте")
        await card.save()

        let operations = await harness.queue.state().operations
        #expect(operations.count == 1)
        guard case let .edit(edit)? = operations.first?.action else {
            Issue.record("not an edit")
            return
        }
        #expect(edit.changes[.amountMinor] == .int(4_000_000))
        #expect(edit.changes[.description] == .string("латте"))
        #expect(edit.expected[.amountMinor] == .int(2_500_000))
        #expect(edit.expected[.description] == .string("кофе"))
    }

    @Test("сумма вернулась к прежней до отправки (A→B→A) — в очереди ничего")
    func backToSeen() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        var card = try card(list)
        card.setAmount(3_000_000)
        await card.save()
        card = try self.card(list)
        card.setAmount(2_500_000)
        await card.save()

        #expect(await harness.queue.state().operations.isEmpty)
        #expect(list.record(id: "rec-1")?.amountMinor == 2_500_000)
    }

    @Test("«Отмена» — запись как была, очередь пуста")
    func cancel() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)
        card.setAmount(9_900_000)
        card.close()

        #expect(list.card == nil)
        #expect(list.record(id: "rec-1")?.amountMinor == 2_500_000)
        #expect(await harness.queue.state().operations.isEmpty)
    }

    @Test("ноль и больше предела сервера — сумма не меняется")
    func amountLimits() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)

        #expect(!card.setAmount(0))
        #expect(!card.setAmount(AmountEntry.maxMinor + 1))
        #expect(card.setAmount(AmountEntry.maxMinor))
        #expect(card.draft.amountMinor == AmountEntry.maxMinor)
    }

    // MARK: Type and category

    @Test("«Доход» снимает категорию до выбора: «Готово» неактивно; выбор — type, semanticType и категория одной правкой")
    func typeChange() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)

        card.chooseType(.income)
        #expect(card.draft.categoryId == nil)
        #expect(!card.canSave)
        #expect(card.categories.map(\.name) == ["Зарплата"])
        card.chooseCategory(CopyFixtures.salary)
        #expect(card.canSave)
        await card.save()

        guard case let .edit(edit)? = await harness.queue.state().operations.first?.action else {
            Issue.record("not an edit")
            return
        }
        #expect(edit.changes[.type] == .string("income"))
        #expect(edit.changes[.semanticType] == .string("income"))
        #expect(edit.changes[.categoryId] == .string(CopyFixtures.salary))
        // A new type checks the category too (раздел 4)
        #expect(Set(edit.expected.keys) == [.type, .semanticType, .categoryId, .needsReview])
        #expect(list.record(id: "rec-1")?.type == .income)
    }

    @Test("выбор категории нового типа закрыли — тип и категория вернулись")
    func typeChangeCancelled() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)

        card.chooseType(.income)
        card.cancelTypeChange()

        #expect(card.draft.type == .expense)
        #expect(card.draft.categoryId == CopyFixtures.food)
        #expect(!card.isChanged)
    }

    @Test("скрытая текущая категория — в списке; другие скрытые и чужого типа — нет")
    func hiddenCurrentCategory() async throws {
        let harness = try OfflineHarness()
        defer { withExtendedLifetime(harness) {} }
        await harness.server.putCategory("cat-gifts", name: "Подарки", isHidden: true)
        await harness.server.putCategory("cat-pets", name: "Питомцы", isHidden: true)
        try await harness.seeded([CopyFixtures.record("rec-1", seq: 0, categoryId: "cat-gifts")])
        let list = harness.makeList()
        await list.reload()
        let card = try card(list)

        let ids = card.categories.map(\.id)
        #expect(ids.contains("cat-gifts"))
        #expect(!ids.contains("cat-pets"))
        #expect(!ids.contains(CopyFixtures.salary))
    }

    @Test("свайп «Категория» открывает карточку сразу на выборе категории")
    func firstStep() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list, step: .category)
        #expect(card.firstStep == .category)
        #expect(card.place == .records)
    }

    @Test("свайп «Категория»: выбор — сразу одна правка, карточка закрыта, «Готово» не нужно")
    func swipeCategorySavesAtOnce() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list, step: .category)
        #expect(card.savesCategoryAtOnce)

        await card.chooseCategoryAndSave(CopyFixtures.cafe)

        #expect(list.card == nil)
        #expect(list.record(id: "rec-1")?.categoryId == CopyFixtures.cafe)
        guard case let .edit(edit)? = await harness.queue.state().operations.first?.action else {
            Issue.record("not an edit")
            return
        }
        #expect(edit.changes == [.categoryId: .string(CopyFixtures.cafe)])
    }

    @Test("карточка по нажатию или с правками — выбор категории ждёт «Готово»")
    func categoryWaitsForDone() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        #expect(!(try card(list)).savesCategoryAtOnce)
        let swiped = try card(list, step: .category)
        swiped.setAmount(3_000_000)
        #expect(!swiped.savesCategoryAtOnce)
    }

    @Test("отклик — на выбор пользователя; тип, вернувшийся сам, его не даёт")
    func choicesForHaptics() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)

        card.chooseType(.income)
        #expect(card.choices == 1)
        card.cancelTypeChange()
        #expect(card.choices == 1)
        card.setNote("кофе")
        #expect(card.choices == 1)
        card.setNote("латте")
        #expect(card.choices == 2)
    }

    @Test("контекстное меню: категория сразу в очередь, без карточки")
    func menuCategory() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        #expect(list.categoryChoices(for: "rec-1").map(\.name) == ["Кафе", "Продукты"])

        await list.chooseCategory(CopyFixtures.cafe, of: "rec-1")

        #expect(list.record(id: "rec-1")?.categoryId == CopyFixtures.cafe)
        #expect(await harness.queue.state().operations.count == 1)
    }

    // MARK: Account and currency

    @Test("счёт в долларах — валюта по счёту, число прежнее, предложен пересчёт; «Пересчитать» берёт его")
    func accountOfOtherCurrency() async throws {
        let (harness, list) = try await seeded(dollars: true)
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)

        card.chooseAccount("acc-usd")
        #expect(card.draft.currency == "USD")
        #expect(card.draft.amountMinor == 2_500_000)
        let offer = try #require(card.recalculation)
        // 25 000 сум at 12 600 сум a dollar
        #expect(offer.amountMinor == 198)
        #expect(offer.label(currency: "USD").text == "Пересчитать: 1,98\u{00A0}USD")

        card.applyRecalculation()
        await card.save()

        guard case let .edit(edit)? = await harness.queue.state().operations.first?.action else {
            Issue.record("not an edit")
            return
        }
        #expect(edit.changes[.accountId] == .string("acc-usd"))
        #expect(edit.changes[.currency] == .string("USD"))
        #expect(edit.changes[.amountMinor] == .int(198))
    }

    @Test("назад на счёт в сумах — предложение пересчёта уходит")
    func backToFirstCurrency() async throws {
        let (harness, list) = try await seeded(dollars: true)
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)

        card.chooseAccount("acc-usd")
        card.chooseAccount(CopyFixtures.card)

        #expect(card.recalculation == nil)
        #expect(card.draft.currency == "UZS")
    }

    // MARK: «!», conflicts, delete

    @Test("«!»: общая фраза; «Да, верно» снимает его с «Готово»")
    func review() async throws {
        let (harness, list) = try await seeded(records: [CopyFixtures.record("rec-1", seq: 0, needsReview: true)])
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)

        await card.load()
        #expect(card.review == RecordReview(assumed: []))
        card.confirmReview()
        await card.save()

        #expect(list.record(id: "rec-1")?.needsReview == false)
    }

    @Test("сумму поменяли в Mini App — конфликт: заметка над списком, в копии сумма сервера")
    func conflict() async throws {
        let kept = CopyFixtures.record("rec-1", seq: 0, amountMinor: 2_700_000, description: "латте")
        let (harness, list) = try await seeded(edits: [
            OperationReply.record(kept, conflicts: #"[{"field":"amountMinor","value":2700000}]"#),
        ])
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)
        card.setAmount(3_000_000)
        card.setNote("латте")
        await card.save()

        await harness.queue.flush()
        await list.reload()

        #expect(list.record(id: "rec-1")?.amountMinor == 2_700_000)
        #expect(list.notes.count == 1)
    }

    @Test("«Удалить операцию» — карточка закрыта, запись ушла, «Удалено · Вернуть»; «Вернуть» снимает удаление")
    func deleteFromCard() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)

        await card.delete()

        #expect(list.card == nil)
        #expect(list.record(id: "rec-1") == nil)
        #expect(list.notice?.text == "Удалено")
        await list.restoreDeleted()
        #expect(list.record(id: "rec-1") != nil)
        #expect(await harness.queue.state().operations.isEmpty)
    }

    @Test("запись удалили, пока карточка открыта — «Готово» закрывает её, правки в очереди нет")
    func goneWhileOpen() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        let card = try card(list)
        try await harness.store.markDeleted("rec-1", at: "2026-12-02T10:00:00.000Z")
        card.setAmount(3_000_000)

        await card.save()

        #expect(list.card == nil)
        #expect(await harness.queue.state().operations.isEmpty)
    }

    @Test("карточка Главной и карточка «Записей» не открыты разом: каждая показывает только свою")
    func places() async throws {
        let (harness, list) = try await seeded()
        defer { withExtendedLifetime(harness) {} }
        list.openCard(for: "rec-1", place: .home)

        #expect(list.cardBinding(.home).wrappedValue?.id == "rec-1")
        #expect(list.cardBinding(.records).wrappedValue == nil)
        list.cardBinding(.records).wrappedValue = nil
        #expect(list.card != nil)
        list.cardBinding(.home).wrappedValue = nil
        #expect(list.card == nil)
    }

    private static func day(_ text: String) -> Date {
        let parts = text.split(separator: "-").compactMap { Int($0) }
        return tashkent.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12))!
    }
}

/// The amount typed on the system's keypad (#653).
@Suite("Сумма карточки: ввод с цифровой клавиатуры")
struct AmountEntryTests {
    @Test("сумы: цифры группами, запятая и ведущие нули отброшены")
    func sums() {
        #expect(AmountEntry.formatted("145000", currency: "UZS") == "145\u{00A0}000")
        #expect(AmountEntry.formatted("0012,5", currency: "UZS") == "125")
        #expect(AmountEntry.minor("145 000", currency: "UZS") == 14_500_000)
        #expect(AmountEntry.minor("", currency: "UZS") == nil)
        #expect(AmountEntry.minor("0", currency: "UZS") == nil)
    }

    @Test("доллары: одна запятая или точка, не больше двух цифр после")
    func dollars() {
        #expect(AmountEntry.formatted("12.345", currency: "USD") == "12,34")
        #expect(AmountEntry.formatted(",5", currency: "USD") == "0,5")
        #expect(AmountEntry.formatted("1,2,3", currency: "USD") == "1,23")
        #expect(AmountEntry.minor("12,5", currency: "USD") == 1250)
        #expect(AmountEntry.minor("0,07", currency: "USD") == 7)
    }

    @Test("текст суммы для поля")
    func textOf() {
        #expect(AmountEntry.text(of: 14_500_000, currency: "UZS") == "145\u{00A0}000")
        #expect(AmountEntry.text(of: 1250, currency: "USD") == "12,5")
        #expect(AmountEntry.text(of: 1207, currency: "USD") == "12,07")
        #expect(AmountEntry.text(of: 1200, currency: "USD") == "12")
    }

    @Test("«Готово» просит сумму и не берёт больше 1 000 000 000")
    func save() {
        #expect(AmountEntry.save(nil) == ("Введите сумму", false))
        #expect(AmountEntry.save(AmountEntry.maxMinor + 100).ready == false)
        #expect(AmountEntry.save(AmountEntry.maxMinor + 100).label == AmountEntry.tooLarge)
        #expect(AmountEntry.save(100) == ("Готово", true))
        #expect(AmountEntry.minor("9999999999999", currency: "UZS") == 99_999_999_999_900)
    }

    @Test("пересчёт сумы ↔ доллары по курсу, от исходной суммы")
    func recalculation() {
        let toDollars = Recalculation.after(move: 12_600_000, from: "UZS", to: "USD", offered: nil, usdRateMinor: 1_260_000)
        #expect(toDollars?.amountMinor == 1000)
        let back = Recalculation.after(move: 12_600_000, from: "USD", to: "UZS", offered: toDollars, usdRateMinor: 1_260_000)
        #expect(back == nil)
        #expect(Recalculation.after(move: 100, from: "UZS", to: "USD", offered: nil, usdRateMinor: nil) == nil)
    }
}
