import Foundation

/// What Home reads to draw itself (#482): the copy with the waiting operations laid over it, its settings and rate,
/// the last `checks` and whether to show them, and what waits in the queue.
struct HomeInput: Sendable {
    var accounts: [CopyAccount] = []
    /// With the waiting edits, deletions and «Вернуть» laid over (`OfflineCopy.records`).
    var records: [CopyRecord] = []
    var moves: [CopyMove] = []
    var categories: [CopyCategory] = []
    var settings: JSONValue?
    var usdRate: JSONValue?
    var checks: SyncChecks?
    /// The `cursor` of the checks the screens show instead of their own numbers (`BalanceReconciler`).
    var serverCursor: Int?
    /// Phrases and payments in the queue: not in the sums, the server gives their amount (раздел 5).
    var queued = 0
    /// What «Проверить» already took away on this phone (#657); `nil` — nothing yet, every new payment counts.
    var reviewSeen: ReviewSeen?
    /// «Это не регулярный» and «Напоминать» of the regular payments (roadmap №2).
    var regularChoices = RegularChoices()
}

/// Home after the board «Главная» of the Mini App (FT-111): the balance card, the month's tiles, the queue's line and
/// the newest records, as text ready for the screen.
struct HomeSummary: Equatable, Sendable {
    /// A name and an amount: «Всего на 3 счетах · 9 743 000», «Карта · 1 250 000 сум».
    struct Line: Equatable, Sendable {
        let label: String
        let value: String
    }

    /// An account of the card opened: its id keeps the row the same when the balance changes; a tap checks its
    /// balance against the bank's (#670), so it carries the balance and the currency too.
    struct AccountLine: Equatable, Sendable, Identifiable {
        let id: String
        let label: String
        let value: String
        let currency: String
        let balanceMinor: Int

        /// What «Сверить остаток» opens with.
        var target: BalanceTarget {
            BalanceTarget(id: id, name: label, currency: currency, balanceMinor: balanceMinor)
        }
    }

    struct Card: Equatable, Sendable {
        /// «Всего на 3 счетах» with two visible accounts and more (the total large, UI/UX audit 2026-12); one account —
        /// its name; none — «Всего на счетах».
        let title: String
        /// «9 743 000» — without the unit.
        let amount: String
        let unit: String
        /// The line that opens the accounts, with its amount and unit: the default account under the total
        /// («Карта · 975 000 сум»; `defaultAccountId` while visible and in сум, else the first visible in сум); with
        /// only dollar accounts and no rate — «Всего на 2 счетах» under the account. Only with two visible accounts
        /// and more.
        let accountsLine: Line?
        /// Each visible account in its own currency, for the card opened.
        let accounts: [AccountLine]
        /// The account shown large, its balance checked by a tap; `nil` — the total is large.
        var main: AccountLine? = nil
        /// The dollars are not in the total: no rate yet.
        let missingRateNote: String?
        let share: Share
        /// «Можно тратить сегодня» (roadmap №7): with a plan of the month it stands in place of `share`.
        var plan: MonthPlan? = nil
    }

    /// The one line under the balance (`spendShare` of the Mini App).
    enum Share: Equatable, Sendable {
        /// «В октябре потрачено 47% дохода», the bar filled as much.
        case share(lead: String, percent: String, tail: String, bar: Int)
        /// «Расходы больше дохода на 1 250 000 сум», the bar full.
        case over(lead: String, amount: String)
        /// No income this month: what will appear here.
        case hint(String)
    }

    struct Tile: Equatable, Sendable {
        /// «Доход за октябрь».
        let label: String
        /// «+16 295 000 сум», «−7 684 400 сум», «0 сум».
        let value: String
    }

    struct Day: Equatable, Sendable, Identifiable {
        /// «Сегодня, 14 октября», «Понедельник, 12 октября» — as «Записи» (#888).
        let title: String
        let rows: [Row]
        var id: String { title }
    }

    struct Row: Equatable, Sendable, Identifiable {
        let id: String
        /// The category's name.
        let title: String
        /// «Такси · Карта»: the note or the merchant and the account, as «Записи» (#888); empty without them.
        let caption: String
        /// The first letter of the category, in its circle.
        let letter: String
        /// A Pastel colour of the category: `mint`, `peach`…
        let color: String
        /// «−25 000 сум», «+1 200,50 USD».
        let amount: String
        let isIncome: Bool
        let needsReview: Bool
    }

    let card: Card
    let income: Tile
    let expense: Tile
    /// The month's dollar records are left out: no rate yet.
    let monthNote: String?
    /// «2 в очереди», or nil with nothing waiting.
    let queued: String?
    /// The five newest records by day, deleted ones left out.
    let days: [Day]
    /// «Проверить · N» (#657): empty — no card.
    var review: HomeReview
    /// «Скоро» (roadmap №2): regular payments expected in the next `RegularSoon.days` days; empty — no card.
    var soon: [RegularSoon] = []
    /// Every regular payment found (#719): the reminders the day before are planned from them.
    var regular: [RegularPayment] = []
    /// The plan of the month set, in minor units of сум; `nil` — none.
    var planMinor: Int? = nil
    /// What the plan's sheet suggests without a plan: the average month of the last three.
    var planSuggestionMinor: Int? = nil
    /// The balance at the month's end (roadmap №8); `nil` in the first days of the month.
    var forecast: MonthForecast? = nil
    /// «Итоги ноября» (roadmap №5): the first `MonthRecap.days` days of a month.
    var recap: MonthRecap? = nil

    static let recentLimit = 5
    static let firstRecordHint =
        "Пока пусто. Скажите или напишите «такси 18к» в поле «Записать…» внизу — Kapelka сама поймёт сумму и категорию."
    static let shareHint = "Здесь появится, какую часть дохода вы потратили за месяц."
}

extension HomeSummary {
    /// Home at this moment: the month is Tashkent's (раздел 5). With `serverCursor` equal to the checks' cursor the
    /// balances, the total and — for the same month — its sums are the server's (`BalanceReconciler`).
    static func make(_ input: HomeInput, now: Date) -> HomeSummary {
        let month = MonthRange.current(at: now) ?? MonthRange(from: "", to: "")
        let book = Self.book(input)
        let balances = Self.balances(input, book: book)
        var totals = book.month(month)
        if let checks = input.checks, checks.cursor == input.serverCursor {
            if checks.month.range == month {
                totals = MonthTotals(
                    incomeMinor: checks.month.incomeMinor, expenseMinor: checks.month.expenseMinor,
                    needsReviewCount: checks.month.needsReviewCount, missingRate: totals.missingRate
                )
            }
        }
        let monthName = HomeWords.monthNominative[month.month - 1]
        let todayParts = tashkent.dateComponents([.year, .month, .day], from: now)
        let today = String(format: "%04d-%02d-%02d", todayParts.year ?? 0, todayParts.month ?? 0, todayParts.day ?? 0)
        let regular = RegularPayments.find(input.records, categories: input.categories, today: today)
            .filter(input.regularChoices.shows)
        let planMinor = MonthPlan.planMinor(input.settings)
        let upcomingMinor = regular
            .filter { $0.currency == "UZS" && $0.nextDay > today && $0.nextDay <= month.to }
            .reduce(0) { $0 + $1.amountMinor }
        let dayOfMonth = todayParts.day ?? 1
        let daysInMonth = Int(month.to.suffix(2)) ?? 30
        var shown = card(balances, defaultAccountId: defaultAccountId(input.settings), totals: totals, month: month.month)
        shown.plan = planMinor.map { plan in
            MonthPlan.make(
                planMinor: plan, spentMinor: totals.expenseMinor, upcomingMinor: upcomingMinor,
                daysLeft: daysInMonth - dayOfMonth + 1,
                lastDay: "\(daysInMonth)\u{00A0}\(HomeWords.monthGenitive[month.month - 1])"
            )
        }
        return HomeSummary(
            card: shown,
            income: Tile(label: "Доход за \(monthName)", value: number(totals.incomeMinor, sign: true, unit: true)),
            expense: Tile(label: "Расход за \(monthName)", value: number(-totals.expenseMinor, sign: true, unit: true)),
            monthNote: monthNote(input, month: month, missingRate: totals.missingRate),
            queued: input.queued > 0 ? "\(input.queued) в очереди" : nil,
            days: days(input.records, categories: input.categories, accounts: input.accounts, now: now),
            review: HomeReview.make(
                input.records, categories: input.categories, accounts: input.accounts,
                seen: input.reviewSeen ?? ReviewSeen(owner: "", since: 0, ids: []), now: now, calendar: tashkent
            ),
            soon: RegularSoon.make(regular, today: today),
            regular: regular,
            planMinor: planMinor,
            planSuggestionMinor: planMinor == nil ? MonthPlan.suggestion(previousMonths(book, before: month)) : nil,
            forecast: MonthForecast.make(
                totalMinor: balances.totalMinor, spentMinor: totals.expenseMinor, upcomingMinor: upcomingMinor,
                dayOfMonth: dayOfMonth, daysInMonth: daysInMonth, monthName: HomeWords.monthPrepositional[month.month - 1],
                lastDay: "\(daysInMonth) \(HomeWords.monthGenitive[month.month - 1])",
                firstRecordedDay: firstRecordedDay(input.records, month: month)
            ),
            recap: dayOfMonth <= MonthRecap.days ? recap(book, month: month, categories: input.categories) : nil
        )
    }

    /// Under the month's tiles: dollars without a rate, and records of the month from before their account was opened
    /// (#927) — in «Расход за …», not in the balance, which otherwise looks wrong.
    static func monthNote(_ input: HomeInput, month: MonthRange, missingRate: Bool) -> String? {
        var notes: [String] = []
        if missingRate { notes.append("Доллары не вошли в итоги месяца: курса пока нет") }
        let accounts = Dictionary(input.accounts.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let before = input.records.lazy.compactMap { record -> CopyAccount? in
            guard !record.isDeleted, !record.isArchived, let id = record.accountId, let account = accounts[id], !account.isHidden,
                  record.date.prefix(10) >= month.from, record.date.prefix(10) <= month.to,
                  !MoneyBook.countsInBalance(account, date: record.date, createdAt: record.createdAt) else { return nil }
            return account
        }.first
        if let account = before {
            notes.append("Записи до \(StatementText.day(account.openingDate)) в остаток «\(account.name)» не входят: счёт открыт с этого дня")
        }
        return notes.isEmpty ? nil : notes.joined(separator: "\n")
    }

    /// The day of `month` the first record is on (#927); 1 when recording began before it.
    private static func firstRecordedDay(_ records: [CopyRecord], month: MonthRange) -> Int {
        guard let first = records.lazy.map({ String($0.date.prefix(10)) }).min(), first > month.from else { return 1 }
        return Int(first.suffix(2)) ?? 1
    }

    /// The month before `month` summed up, against the one before it.
    private static func recap(_ book: MoneyBook, month: MonthRange, categories: [CopyCategory]) -> MonthRecap? {
        guard let first = DayNumber.of(month.from), let previous = MonthRange(containing: DayNumber.text(first - 1)),
              let start = DayNumber.of(previous.from), let before = MonthRange(containing: DayNumber.text(start - 1))
        else { return nil }
        return MonthRecap.make(book, month: previous, before: before, categories: categories)
    }

    /// The totals of the three months before `month`, the nearest first.
    private static func previousMonths(_ book: MoneyBook, before month: MonthRange) -> [MonthTotals] {
        var ranges: [MonthRange] = []
        var day = month.from
        for _ in 0..<3 {
            guard let number = DayNumber.of(day), let previous = MonthRange(containing: DayNumber.text(number - 1)) else { break }
            ranges.append(previous)
            day = previous.from
        }
        return ranges.map { book.month($0) }
    }

    /// Tashkent's calendar: the days of the server.
    static var tashkent: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = MonthRange.serverZone
        return calendar
    }

    /// The balances Home shows: the server's while its checks are the ones shown, the phone's own otherwise. «Сверить
    /// остаток» weighs the typed balance against the same (#670).
    static func balances(_ input: HomeInput, book: MoneyBook? = nil) -> AccountsSummary {
        let own = (book ?? Self.book(input)).balances()
        guard let checks = input.checks, checks.cursor == input.serverCursor else { return own }
        return serverBalances(own, checks)
    }

    private static func book(_ input: HomeInput) -> MoneyBook {
        MoneyBook(
            accounts: input.accounts, records: input.records, moves: input.moves,
            usdRateMinor: UsdRate.effectiveMinor(input.usdRate)
        )
    }

    private static func serverBalances(_ own: AccountsSummary, _ checks: SyncChecks) -> AccountsSummary {
        let server = Dictionary(checks.accounts.map { ($0.id, $0.balanceMinor) }, uniquingKeysWith: { first, _ in first })
        let accounts = own.accounts.map { AccountBalance(account: $0.account, balanceMinor: server[$0.id] ?? $0.balanceMinor) }
        return AccountsSummary(accounts: accounts, totalMinor: checks.totalMinor, missingRate: own.missingRate)
    }

    private static func defaultAccountId(_ settings: JSONValue?) -> String? {
        guard case let .object(values)? = settings, case let .string(id)? = values["defaultAccountId"] else { return nil }
        return id
    }

    // MARK: - The card

    private static func card(_ summary: AccountsSummary, defaultAccountId: String?, totals: MonthTotals, month: Int) -> Card {
        let visible = summary.accounts.filter { !$0.account.isHidden }
        let inSum = visible.filter { $0.account.currency == "UZS" }
        let main = inSum.first { $0.id == defaultAccountId } ?? inSum.first ?? visible.first
        // Two accounts and more: the total large (UI/UX audit 2026-12, P1) — one account large read as «all I have».
        // Only dollar accounts without a rate leave nothing to add up: then the account, as before
        let totalLarge = visible.count > 1 && !(inSum.isEmpty && summary.missingRate)
        let shared = (
            accounts: visible.map(line),
            missingRateNote: visible.count > 1 && summary.missingRate ? "Доллары не вошли в итог: курса пока нет" : nil,
            share: share(totals, month: month)
        )
        if totalLarge {
            return Card(
                title: "Всего на \(visible.count) \(HomeWords.accountsIn(visible.count))",
                amount: number(summary.totalMinor),
                unit: MoneyText.unit("UZS"),
                accountsLine: main.map { Line(label: $0.account.name, value: MoneyText.format(minor: $0.balanceMinor, currency: $0.account.currency)) },
                accounts: shared.accounts,
                main: nil,
                missingRateNote: shared.missingRateNote,
                share: shared.share
            )
        }
        let large = main.map { ($0.balanceMinor, $0.account.currency) } ?? (summary.totalMinor, "UZS")
        let label = "Всего на \(visible.count) \(HomeWords.accountsIn(visible.count))"
        return Card(
            title: main?.account.name ?? "Всего на счетах",
            amount: number(large.0, currency: large.1),
            unit: MoneyText.unit(large.1),
            accountsLine: visible.count > 1 ? Line(label: label, value: MoneyText.format(minor: summary.totalMinor, currency: "UZS")) : nil,
            accounts: shared.accounts,
            main: main.map(line),
            missingRateNote: shared.missingRateNote,
            share: shared.share
        )
    }

    private static func line(_ balance: AccountBalance) -> AccountLine {
        AccountLine(
            id: balance.id, label: balance.account.name,
            value: MoneyText.format(minor: balance.balanceMinor, currency: balance.account.currency),
            currency: balance.account.currency, balanceMinor: balance.balanceMinor
        )
    }

    /// `spendShare` of the Mini App: the share of the month's income spent; over it — by how much; no income — a hint.
    static func share(_ totals: MonthTotals, month: Int) -> Share {
        guard totals.incomeMinor > 0 else { return .hint(shareHint) }
        let over = totals.expenseMinor - totals.incomeMinor
        if over > 0, MoneyText.format(minor: over, currency: "UZS") != MoneyText.format(minor: 0, currency: "UZS") {
            return .over(lead: "Расходы больше дохода на", amount: MoneyText.format(minor: over, currency: "UZS"))
        }
        // `Math.round` of the Mini App: half up
        let percent = (totals.expenseMinor * 200 + totals.incomeMinor) / (totals.incomeMinor * 2)
        return .share(
            lead: "В \(HomeWords.monthPrepositional[month - 1]) потрачено", percent: "\(percent)%", tail: "дохода",
            bar: min(100, max(0, percent))
        )
    }

    // MARK: - The records

    /// The days as «Записи» names them, the rows as «Записи» writes them (#888): one look for one record.
    private static func days(
        _ records: [CopyRecord], categories: [CopyCategory], accounts: [CopyAccount], now: Date
    ) -> [Day] {
        let byId = Dictionary(categories.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let accountNames = Dictionary(accounts.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        let recent = newest(records)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = MonthRange.serverZone
        var days: [Day] = []
        for record in recent {
            let row = row(
                record, category: record.categoryId.flatMap { byId[$0] },
                account: record.accountId.flatMap { accountNames[$0] }
            )
            let title = RecordDays.title(ofDay: String(record.date.prefix(10)), now: now, calendar: calendar)
            if let last = days.last, last.title == title {
                days[days.count - 1] = Day(title: title, rows: last.rows + [row])
            } else {
                days.append(Day(title: title, rows: [row]))
            }
        }
        return days
    }

    /// The `recentLimit` newest by day, then by the moment written, ties in the copy's order — one pass, without
    /// sorting the whole history (#658). The copy's own order is not enough: a waiting edit may move a record's day.
    static func newest(_ records: [CopyRecord]) -> [CopyRecord] {
        var newest: [CopyRecord] = []
        for record in records where !record.isDeleted && !record.isArchived {
            if newest.count == recentLimit, let last = newest.last, !isNewer(record, than: last) { continue }
            let place = newest.firstIndex { isNewer(record, than: $0) } ?? newest.count
            newest.insert(record, at: place)
            if newest.count > recentLimit {
                newest.removeLast()
            }
        }
        return newest
    }

    private static func isNewer(_ record: CopyRecord, than other: CopyRecord) -> Bool {
        (record.date.prefix(10), record.createdAt ?? "") > (other.date.prefix(10), other.createdAt ?? "")
    }

    private static func row(_ record: CopyRecord, category: CopyCategory?, account: String?) -> Row {
        let note = [record.description, record.merchant ?? ""]
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty } ?? ""
        let name = category?.name ?? (record.type == .income ? "Доход" : "Расход")
        let signed = record.type == .income ? record.amountMinor : -record.amountMinor
        return Row(
            id: record.id, title: name,
            caption: [note.isEmpty ? nil : note, account].compactMap { $0 }.joined(separator: " · "), letter: String(name.prefix(1)).uppercased(),
            color: category?.color ?? "mist",
            amount: number(signed, currency: record.currency, sign: true, unit: true),
            isIncome: record.type == .income, needsReview: record.needsReview
        )
    }

    // MARK: - Numbers

    /// `formatMinor` without the unit by default: «9 743 000», «+16 295 000», «−7 684 400».
    static func number(_ minor: Int, currency: String = "UZS", sign: Bool = false, unit: Bool = false) -> String {
        let text = MoneyText.format(minor: minor, currency: currency, sign: sign ? .always : .auto)
        guard !unit else { return text }
        let suffix = MoneyText.nonBreakingSpace + MoneyText.unit(currency)
        return text.hasSuffix(suffix) ? String(text.dropLast(suffix.count)) : text
    }
}

/// The words of Home.
enum HomeWords {
    /// «Доход за октябрь».
    static let monthNominative = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь",
                                  "октябрь", "ноябрь", "декабрь"]
    /// «К 31 октября».
    static let monthGenitive = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября",
                                "октября", "ноября", "декабря"]
    /// «В октябре потрачено».
    static let monthPrepositional = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе",
                                     "сентябре", "октябре", "ноябре", "декабре"]

    /// «на 1 счёте», «на 21 счёте», «на 3 счетах», «на 11 счетах».
    static func accountsIn(_ count: Int) -> String {
        count % 10 == 1 && count % 100 != 11 ? "счёте" : "счетах"
    }
}

