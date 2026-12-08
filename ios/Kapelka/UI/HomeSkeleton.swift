import SwiftUI

/// Home while the copy on the phone is read (#826): the same balance card, tiles and newest records, drawn as
/// placeholders (`redacted`), so the screen does not jump from a line of text to the whole layout. It breathes softly —
/// still with «Уменьшение движения»; VoiceOver reads «Загрузка».
struct HomeSkeleton: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dim = false

    var body: some View {
        let summary = HomeSkeleton.summary
        VStack(alignment: .leading, spacing: 12) {
            HomeBalanceCard(card: summary.card)
            HomeTiles(income: summary.income, expense: summary.expense, note: nil)
            HomeRecent(days: summary.days, openRecords: {})
        }
        .redacted(reason: .placeholder)
        .allowsHitTesting(false)
        .opacity(dim ? 0.55 : 1)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { dim = true }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Загрузка")
    }

    /// The shape of a usual Home: one account, a month of income and expenses, three records over two days. Its words
    /// and numbers are never read — only their lengths draw the placeholders.
    static let summary: HomeSummary = {
        var input = HomeInput()
        input.accounts = [
            CopyAccount(
                id: "card", name: "Карта", kind: "card", currency: "UZS", openingBalanceMinor: 1_234_567_00,
                openingDate: "2026-01-01", openingAt: nil, isHidden: false, sortOrder: 0, seq: 1
            ),
        ]
        input.categories = [
            CopyCategory(id: "c", type: .expense, name: "Категория", color: "sand", isHidden: false, isOther: false,
                         sortOrder: 0, presetKey: nil, seq: 1),
            CopyCategory(id: "i", type: .income, name: "Доход", color: "mint", isHidden: false, isOther: false,
                         sortOrder: 0, presetKey: nil, seq: 1),
        ]
        let now = Date(timeIntervalSince1970: 1_792_479_600)
        func record(_ id: String, _ amount: Int, _ category: String, _ type: Record.Kind, _ date: String) -> CopyRecord {
            CopyRecord(
                id: id, amountMinor: amount, type: type, semanticType: type.rawValue, needsReview: false,
                description: "Запись дня", date: date, merchant: nil, categoryId: category, accountId: "card",
                currency: "UZS", source: "telegram", clientId: nil, isArchived: false,
                createdAt: "\(date)T09:00:00.000Z", updatedAt: nil, deletedAt: nil, seq: 1
            )
        }
        input.records = [
            record("a", 12_345_600, "c", .expense, "2026-10-20"),
            record("b", 2_345_600, "c", .expense, "2026-10-20"),
            record("c", 123_456_700, "i", .income, "2026-10-19"),
        ]
        return HomeSummary.make(input, now: now)
    }()
}
