import Foundation

/// A payment that comes back every month (#719): a subscription, the rent, the internet, a loan. Found in the copy on the
/// phone, nothing is asked of the user: the same merchant (or note), in the same currency, in at least three different
/// months, about once a month, at about the same amount, and seen in the last ~45 days.
struct RegularPayment: Equatable, Identifiable, Sendable {
    /// The merchant or the note it is grouped by, folded.
    let id: String
    /// As the last record wrote it.
    let name: String
    let categoryName: String?
    let color: String
    let currency: String
    /// The usual amount: the median.
    let amountMinor: Int
    /// The last time's amount: «подорожал» when it is over the usual one by more than 5%.
    let lastMinor: Int
    let months: Int
    /// `YYYY-MM-DD` of the last payment and of the next one expected (a month after it).
    let lastDay: String
    let nextDay: String
    /// The record of the last payment.
    let lastRecordId: String
    /// Every payment found, the newest first: the payment's screen lists them (UX audit 2026-12-06).
    var charges: [Charge] = []

    struct Charge: Equatable, Identifiable, Sendable {
        let recordId: String
        /// `YYYY-MM-DD`.
        let day: String
        let amountMinor: Int

        var id: String { recordId }
    }

    var rose: Bool { lastMinor > amountMinor + amountMinor / 20 }
}

enum RegularPayments {
    /// Months a payment must be seen in.
    static let minMonths = 3
    /// The last payment no longer than this ago: one stopped is not listed.
    static let activeDays = 45
    /// How far back the history is read.
    static let lookbackDays = 400

    /// The regular payments of the copy, the next one first.
    static func find(_ records: [CopyRecord], categories: [CopyCategory], today: String) -> [RegularPayment] {
        guard let todayNumber = DayNumber.of(today) else { return [] }
        let byId = Dictionary(categories.map { ($0.id, $0) }) { first, _ in first }
        var groups: [String: [CopyRecord]] = [:]
        for record in records where !record.isDeleted && !record.isArchived && MoneyBook.countsAs(record) == .expense {
            guard let day = DayNumber.of(record.date), todayNumber - day <= lookbackDays, record.amountMinor > 0 else {
                continue
            }
            let label = Self.label(record)
            guard !label.isEmpty else { continue }
            groups["\(Self.fold(label))|\(record.currency)", default: []].append(record)
        }
        var found: [RegularPayment] = []
        for (key, list) in groups {
            let sorted = list.sorted { $0.date < $1.date }
            let months = Set(sorted.map { String($0.date.prefix(7)) })
            // About once a month: daily things — the metro, coffee — are not «regular payments»
            guard months.count >= minMonths, sorted.count <= months.count * 2,
                  let last = sorted.last, let lastNumber = DayNumber.of(last.date),
                  todayNumber - lastNumber <= activeDays else { continue }
            let amounts = sorted.map(\.amountMinor).sorted()
            let median = amounts[amounts.count / 2]
            let near = amounts.filter { abs($0 - median) * 5 <= median }.count
            guard near * 10 >= amounts.count * 6 else { continue }
            let category = last.categoryId.flatMap { byId[$0] }
            found.append(RegularPayment(
                id: key, name: label(last), categoryName: category?.name, color: category?.color ?? "mist",
                currency: last.currency, amountMinor: median, lastMinor: last.amountMinor, months: months.count,
                lastDay: String(last.date.prefix(10)), nextDay: monthLater(String(last.date.prefix(10))),
                lastRecordId: last.id,
                charges: sorted.reversed().map {
                    RegularPayment.Charge(recordId: $0.id, day: String($0.date.prefix(10)), amountMinor: $0.amountMinor)
                }
            ))
        }
        return found.sorted { ($0.nextDay, $0.name) < ($1.nextDay, $1.name) }
    }

    /// The usual sum of a month in сум: the dollars are left out — and named under it (`otherCurrencies`).
    static func monthlyMinor(_ payments: [RegularPayment]) -> Int {
        payments.filter { $0.currency == "UZS" }.reduce(0) { $0 + $1.amountMinor }
    }

    /// What the сум total leaves out, each currency summed: «и ещё 10,99 USD». `nil` when all are in сум — before, the
    /// dollars dropped out of the total without a word (UX audit 2026-12-06).
    static func otherCurrencies(_ payments: [RegularPayment]) -> String? {
        var sums: [String: Int] = [:]
        for payment in payments where payment.currency != "UZS" {
            sums[payment.currency, default: 0] += payment.amountMinor
        }
        guard !sums.isEmpty else { return nil }
        let parts = sums.keys.sorted().map { MoneyText.format(minor: sums[$0] ?? 0, currency: $0) }
        return "и ещё " + parts.joined(separator: ", ")
    }

    private static func label(_ record: CopyRecord) -> String {
        let merchant = (record.merchant ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return merchant.isEmpty ? record.description.trimmingCharacters(in: .whitespacesAndNewlines) : merchant
    }

    private static func fold(_ text: String) -> String {
        text.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// The same day a month later; the 31st of a short month becomes its last day.
    static func monthLater(_ day: String) -> String {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return day }
        var (year, month) = (parts[0], parts[1] + 1)
        if month > 12 { (year, month) = (year + 1, 1) }
        let lengths = [31, (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
        return String(format: "%04d-%02d-%02d", year, month, min(parts[2], lengths[month - 1]))
    }
}

/// Reads the copy for «Регулярные платежи» off the main thread.
enum RegularPaymentsSource {
    static func read(
        _ copy: OfflineCopy, choices: RegularChoices = RegularChoices(), now: Date = Date()
    ) async -> [RegularPayment] {
        await Task.detached(priority: .userInitiated) {
            guard let records = try? await copy.records(), let categories = try? await copy.store.categories() else {
                return []
            }
            let parts = HomeSummary.tashkent.dateComponents([.year, .month, .day], from: now)
            let today = String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
            return RegularPayments.find(records, categories: categories, today: today).filter(choices.shows)
        }.value
    }
}
