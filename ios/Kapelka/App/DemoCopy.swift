import Foundation

#if DEBUG && targetEnvironment(simulator)
/// The demo's data (#948): a person of Kapelka's real scale — four months, several hundred records, a turnover of
/// well over 100 million сум, every kind of record the server has (returns, debts, a deposit, transfers, dollars),
/// hidden accounts, long bank names and days whose totals run to millions both ways. Screens checked on a dozen small
/// records broke on real ones (#946: a long day total squeezed the day's title to a letter a line).
///
/// The same every run: a fixed seed, days counted back from the day it runs, so «Главная» and «Обзор» always have a
/// month to show. Nothing of a real account: names and sums are made up to look like one.
enum DemoCopy {
    /// Days of history, today included.
    static let days = 122

    static func page(now: Date) -> SyncPage {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tashkent") ?? .current
        var book = Book(now: now, calendar: calendar)
        book.write()
        return SyncPage(
            epoch: "ui-demo",
            cursor: book.seq,
            transactions: book.records,
            accounts: accounts(opening: book.day(days)),
            moves: book.moves,
            categories: categories,
            settings: .object(["defaultAccountId": .string("card")]),
            usdRate: .object(["effective": .object(["rateMinor": .number(Double(usdRateMinor))])])
        )
    }

    /// 12 850 сум for a dollar, in minor units of сум.
    static let usdRateMinor = 1_285_000

    // MARK: - Accounts and categories

    private static func accounts(opening: String) -> [CopyAccount] {
        func account(
            _ id: String, _ name: String, kind: String = "card", currency: String = "UZS", minor: Int, order: Int,
            hidden: Bool = false
        ) -> CopyAccount {
            CopyAccount(
                id: id, name: name, kind: kind, currency: currency, openingBalanceMinor: minor, openingDate: opening,
                openingAt: nil, isHidden: hidden, sortOrder: order, seq: 1
            )
        }
        return [
            account("card", "Карта TBC Visa", minor: 420_000_000, order: 0),
            account("salary", "ЗП Davr Bank", minor: 180_000_000, order: 1),
            account("saderat", "Saderat Uzcard", minor: 95_000_000, order: 2),
            account("cash", "Наличные", kind: "cash", minor: 150_000_000, order: 3),
            account("usd", "Доллары", currency: "USD", minor: 120_000, order: 4),
            account("deposit", "Вклад TBC", minor: 2_000_000_000, order: 5, hidden: true),
            account("old", "Старая карта Uzum", minor: 0, order: 6, hidden: true),
        ]
    }

    private static let categories: [CopyCategory] = {
        let list: [(String, String, String, Record.Kind, Bool)] = [
            ("food", "Продукты", "peach", .expense, false), ("transport", "Транспорт", "sky", .expense, false),
            ("cafe", "Кафе", "rose", .expense, false), ("home", "Дом", "sand", .expense, false),
            ("phone", "Связь", "lilac", .expense, false), ("health", "Здоровье", "mint", .expense, false),
            ("family", "Семья", "butter", .expense, false), ("shopping", "Покупки", "butter", .expense, false),
            ("fun", "Развлечения", "lilac", .expense, false), ("gifts", "Подарки", "rose", .expense, false),
            ("debts", "Долги", "mist", .expense, false), ("refund", "Возврат", "mint", .expense, false),
            ("other", "Другое", "mist", .expense, true),
            ("pay", "Зарплата", "mint", .income, false), ("freelance", "Фриланс", "sky", .income, false),
            ("otherIncome", "Другой доход", "mist", .income, true),
        ]
        return list.enumerated().map { index, item in
            let (id, name, color, type, isOther) = item
            return CopyCategory(
                id: id, type: type, name: name, color: color, isHidden: false, isOther: isOther, sortOrder: index,
                presetKey: nil, seq: 1
            )
        }
    }()

    // MARK: - The records

    /// Writes the history day by day, oldest first.
    private struct Book {
        let now: Date
        let calendar: Calendar
        private(set) var records: [CopyRecord] = []
        private(set) var moves: [CopyMove] = []
        private(set) var seq = 0
        /// A reference: the arguments of a mutating `add` draw from it without touching the book
        private let random = SplitMix(seed: 948)
        private let formatter: DateFormatter

        init(now: Date, calendar: Calendar) {
            self.now = now
            self.calendar = calendar
            let formatter = DateFormatter()
            formatter.calendar = calendar
            formatter.timeZone = calendar.timeZone
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.dateFormat = "yyyy-MM-dd"
            self.formatter = formatter
        }

        func day(_ back: Int) -> String {
            formatter.string(from: calendar.date(byAdding: .day, value: -back, to: now) ?? now)
        }

        mutating func write() {
            for back in stride(from: DemoCopy.days - 1, through: 0, by: -1) {
                let date = calendar.date(byAdding: .day, value: -back, to: now) ?? now
                let dayOfMonth = calendar.component(.day, from: date)
                let weekday = calendar.component(.weekday, from: date)
                writeDay(day(back), back: back, dayOfMonth: dayOfMonth, weekday: weekday)
            }
        }

        private mutating func writeDay(_ date: String, back: Int, dayOfMonth: Int, weekday: Int) {
            var hour = 7
            func at() -> String {
                hour = min(hour + 1, 22)
                return "\(date)T\(String(format: "%02d", hour - 5)):\(String(format: "%02d", random.int(0..<60))):00.000Z"
            }

            // Every day: the metro at night, as the TBC statement has it, and the rides of the day by Apple Pay
            for _ in 0..<random.int(1..<4) {
                add(2_500, "transport", "Метро", date: date, at: at(), source: "apple_pay")
            }
            if random.chance(0.45) {
                add(random.sum(18_000, 65_000), "transport", "Такси", merchant: "YANDEX GO TAXI TASHKENT", date: date,
                    at: at(), source: "apple_pay")
            }
            if random.chance(0.55) {
                add(random.sum(22_000, 48_000), "cafe", "Кофе", merchant: random.pick(Self.coffee), date: date, at: at(),
                    source: "apple_pay")
            }
            if random.chance(0.6) {
                add(random.sum(45_000, 450_000), "food", "Продукты", merchant: random.pick(Self.shops), date: date,
                    at: at(), account: random.chance(0.8) ? "card" : "cash", source: "apple_pay")
            }
            if weekday != 1, weekday != 7, random.chance(0.5) {
                add(random.sum(45_000, 140_000), "cafe", "Обед", merchant: random.pick(Self.lunch), date: date, at: at(),
                    account: random.chance(0.3) ? "saderat" : "card", source: "telegram")
            }
            // The colleagues return their share of a lunch: a minus in «Возврат», not income (#934)
            if random.chance(0.12) {
                add(random.sum(50_000, 200_000), "refund", "Скинули за обед", date: date, at: at(), type: .income,
                    semantic: "reimbursement", account: "saderat", source: "statement")
            }
            if weekday == 7 {
                add(random.sum(300_000, 900_000), "food", "Рынок", merchant: "Чорсу базар", date: date, at: at(),
                    account: "cash", source: "voice")
            }
            if random.chance(0.08) {
                add(random.sum(80_000, 900_000), "health", "Аптека", merchant: random.pick(Self.health), date: date,
                    at: at(), source: "statement")
            }
            if random.chance(0.1) {
                add(random.sum(120_000, 1_600_000), "shopping", "Покупки", merchant: random.pick(Self.stores),
                    date: date, at: at(), source: "statement")
            }
            if random.chance(0.06) {
                add(random.sum(100_000, 600_000), "fun", "Кино", merchant: "CINEMA PARK NEXT TASHKENT", date: date,
                    at: at())
            }
            if random.chance(0.07) {
                add(random.sum(200_000, 1_500_000), "family", random.pick(["Жене", "Маме", "Брату Давлату", "Детсад"]),
                    date: date, at: at(), source: "statement")
            }

            // The month: salary and advance on the salary card, rent, bills, a transfer to the main card
            switch dayOfMonth {
            case 1:
                add(16_295_000, "pay", "Зарплата за месяц", date: date, at: at(), type: .income, account: "salary",
                    source: "statement")
                move(transfer: 7_000_000, from: "salary", to: "card", date: date, note: "С ЗП на TBC")
                add(7_474_000, "home", "Аренда квартиры", date: date, at: at(), account: "salary", source: "telegram")
            case 5:
                add(random.sum(380_000, 520_000), "home", "Коммунальные",
                    merchant: "ГК РУз ПО ЭКОЛОГИИ И ОХРАНЕ ОКРУЖАЮЩЕЙ СРЕДЫ (ТАШКЕНТСКОЕ ГОРОДСКОЕ УПРАВЛЕНИЕ)",
                    date: date, at: at(), source: "statement")
                add(150_000, "phone", "Мобильная связь", merchant: "Beeline Uzbekistan", date: date, at: at())
                add(199_000, "phone", "Интернет", merchant: "Uzonline", date: date, at: at())
            case 10:
                move(transfer: 3_000_000, from: "card", to: "cash", date: date, note: "Снял в банкомате")
            case 15:
                add(6_500_000, "pay", "Аванс", date: date, at: at(), type: .income, account: "salary",
                    source: "statement")
                move(transfer: 3_000_000, from: "salary", to: "card", date: date, note: nil)
            case 20:
                // Dollars: a freelance payment, half changed to сумы at the bank's rate
                let dollars = random.sum(500, 1_200)
                add(dollars, "freelance", "Лендинг для клиента", date: date, at: at(), type: .income, account: "usd",
                    currency: "USD", source: "telegram")
                move(exchange: dollars / 2 * 100, uzs: dollars / 2 * 12_780, date: date)
            case 25:
                add(5_000_000, "other", "На вклад", date: date, at: at(), semantic: "saving_deposit", account: "salary",
                    source: "telegram")
            default:
                break
            }

            // A few days that stand out: a renovation of millions with dollars both ways, a debt, a bonus
            switch back {
            case 9:
                add(14_317_481, "home", "Ремонт кухни", merchant: "OOO «STROY MARKET TASHKENT» ФИЛИАЛ ЮНУСАБАД",
                    date: date, at: at(), account: "salary", source: "statement")
                add(85, "shopping", "Подписка", merchant: "APPLE.COM/BILL", date: date, at: at(), account: "usd",
                    currency: "USD", source: "statement")
                add(163, "freelance", "Перевод от клиента", date: date, at: at(), type: .income, account: "usd",
                    currency: "USD", source: "telegram")
            case 23:
                add(3_000_000, "debts", "Дал в долг Азиз ака", date: date, at: at(), semantic: "debt", account: "cash",
                    source: "voice")
            case 40:
                add(1_300_000, "debts", "Друг вернул долг", date: date, at: at(), type: .income, semantic: "debt",
                    account: "cash", source: "voice")
            case 57:
                add(12_000_000, "pay", "Премия за квартал", date: date, at: at(), type: .income, account: "salary",
                    source: "statement")
            case 70:
                move(adjustment: 98_500_000, account: "cash", date: date)
            default:
                break
            }

            // The newest days still wait for an answer in «Проверить»
            if back < 3 {
                add(random.sum(30_000, 250_000), "other", "Перевод с карты", merchant: "P2P UZCARD → HUMO 8600 **** 4412",
                    date: date, at: at(), review: true, source: "statement")
            }
            if back == 0 {
                add(186_400, "food", "Супермаркет", merchant: "KORZINKA", date: date, at: at(), source: "telegram")
            }
        }

        // MARK: Writing

        private mutating func add(
            _ amount: Int, _ category: String, _ note: String, merchant: String? = nil, date: String, at: String,
            type: Record.Kind = .expense, semantic: String? = nil, account: String = "card", currency: String = "UZS",
            review: Bool = false, source: String = "telegram"
        ) {
            seq += 1
            records.append(CopyRecord(
                id: "d\(seq)", amountMinor: amount * 100, type: type, semanticType: semantic ?? type.rawValue,
                needsReview: review, description: note, date: date, merchant: merchant, categoryId: category,
                accountId: account, currency: currency, source: source, clientId: nil, isArchived: false,
                createdAt: at, updatedAt: nil, deletedAt: nil, seq: seq
            ))
        }

        private mutating func move(transfer amount: Int, from: String, to: String, date: String, note: String?) {
            seq += 1
            moves.append(CopyMove(
                id: "m\(seq)", kind: "transfer", fromAccountId: from, toAccountId: to, fromAmountMinor: amount * 100,
                toAmountMinor: amount * 100, dealRateMinor: nil, cbuRateMinor: nil, date: date, note: note,
                createdAt: "\(date)T06:00:00.000Z", deletedAt: nil, seq: seq
            ))
        }

        private mutating func move(exchange centsMinor: Int, uzs: Int, date: String) {
            seq += 1
            moves.append(CopyMove(
                id: "m\(seq)", kind: "exchange", fromAccountId: "usd", toAccountId: "card", fromAmountMinor: centsMinor,
                toAmountMinor: uzs * 100, dealRateMinor: 1_278_000, cbuRateMinor: DemoCopy.usdRateMinor, date: date,
                note: "Обмен в TBC", createdAt: "\(date)T07:00:00.000Z", deletedAt: nil, seq: seq
            ))
        }

        private mutating func move(adjustment balanceMinor: Int, account: String, date: String) {
            seq += 1
            moves.append(CopyMove(
                id: "m\(seq)", kind: "adjustment", fromAccountId: nil, toAccountId: account, fromAmountMinor: nil,
                toAmountMinor: balanceMinor, dealRateMinor: nil, cbuRateMinor: nil, date: date, note: nil,
                createdAt: "\(date)T15:00:00.000Z", deletedAt: nil, seq: seq
            ))
        }

        // MARK: Names, as banks write them

        static let coffee = ["Coffee Box", "BREW COFFEE TASHKENT CITY MALL", "Starbucks Next", "Кофейня у дома"]
        static let shops = [
            "KORZINKA", "OOO «KORZINKA.UZ» SUPERMARKET №47 MIRZO-ULUGBEK", "Makro", "HAVAS FOOD CITY",
            "Carrefour Samarqand Darvoza",
        ]
        static let lunch = ["Rayhon milliy taomlari", "Evos", "Столовая на работе", "OQTEPA LAVASH CHILONZOR 9-KVARTAL"]
        static let health = ["Dori-Darmon", "GRAND PHARM APTEKA №12", "Akfa Medline"]
        static let stores = ["Uzum Market", "Texnomart", "ZARA Tashkent City Mall", "MEDIAPARK SAMARQAND DARVOZA"]
    }
}

/// A fixed sequence of numbers (SplitMix64): the demo is the same on every run and every machine.
final class SplitMix {
    private var state: UInt64

    init(seed: UInt64) {
        state = seed
    }

    func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE5_E9B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }

    func int(_ range: Range<Int>) -> Int {
        range.lowerBound + Int(next() % UInt64(range.count))
    }

    func chance(_ probability: Double) -> Bool {
        Double(next() % 10_000) / 10_000 < probability
    }

    /// A sum between two, rounded to 100 сум above 10 000 as people pay.
    func sum(_ low: Int, _ high: Int) -> Int {
        let value = int(low..<(high + 1))
        return value >= 10_000 ? value / 100 * 100 : value
    }

    func pick<T>(_ list: [T]) -> T {
        list[int(0..<list.count)]
    }
}
#endif
