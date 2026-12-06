import SwiftUI

/// «Регулярные платежи» (#719): what comes back every month — subscriptions, rent, internet — found in the copy, the
/// next one first, with the usual sum of a month on top. Pushed from «Аналитика»; a row opens its last record.
struct RegularPaymentsView: View {
    let load: () async -> [RegularPayment]
    var records: RecordsList?

    @State private var payments: [RegularPayment]?

    var body: some View {
        List {
            if let payments, !payments.isEmpty {
                Section {
                    ForEach(payments) { payment in
                        Button {
                            records?.openCard(for: payment.lastRecordId, place: .analytics)
                        } label: {
                            RegularPaymentRow(payment: payment)
                        }
                        .buttonStyle(.plain)
                    }
                } header: {
                    // The section's header, not a row of its own: as a clear row its first letter was cut off
                    // (UX audit 2026-12-06)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(MoneyText.format(minor: RegularPayments.monthlyMinor(payments), currency: "UZS"))
                            .font(.title.weight(.heavy).monospacedDigit())
                            .foregroundStyle(PastelColor.ink.color)
                        Text("обычно в месяц · \(payments.count) \(Self.payments(payments.count))")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(PastelColor.muted.color)
                        if let other = RegularPayments.otherCurrencies(payments) {
                            Text(other)
                                .font(.footnote.weight(.semibold).monospacedDigit())
                                .foregroundStyle(PastelColor.ink.color)
                        }
                    }
                    .textCase(nil)
                    .padding(.bottom, 8)
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                } footer: {
                    Text("Одно и то же место не меньше трёх месяцев, примерно раз в месяц и на похожую сумму. Найдено по вашим записям на телефоне.")
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .overlay {
            if payments == nil {
                ProgressView()
            } else if payments?.isEmpty == true {
                ContentUnavailableView(
                    "Регулярных платежей нет", systemImage: "repeat",
                    description: Text("Появятся, когда одно место будет списывать похожую сумму три месяца подряд")
                )
            }
        }
        .navigationTitle("Регулярные платежи")
        .navigationBarTitleDisplayMode(.inline)
        .task { payments = await load() }
        .refreshable { payments = await load() }
    }

    static func payments(_ count: Int) -> String {
        let (tens, ones) = (count % 100, count % 10)
        if (11...14).contains(tens) { return "платежей" }
        return ones == 1 ? "платёж" : (2...4).contains(ones) ? "платежа" : "платежей"
    }
}

private struct RegularPaymentRow: View {
    let payment: RegularPayment

    var body: some View {
        HStack(spacing: 12) {
            Text(payment.name.prefix(1).uppercased())
                .font(.subheadline.weight(.heavy))
                .foregroundStyle(PastelColor.pastelInk.color)
                .frame(width: 40, height: 40)
                .background(PastelColor.pastel(payment.color).color, in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(payment.name)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .lineLimit(1)
                Text(caption)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(payment.rose ? Color.orange : PastelColor.muted.color)
                    // Whole: the reason of the orange — «в последний раз …» — comes last (UX audit 2026-12-06)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            Text(MoneyText.format(minor: payment.amountMinor, currency: payment.currency))
                .font(.subheadline.weight(.bold).monospacedDigit())
                .foregroundStyle(PastelColor.ink.color)
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }

    private var caption: String {
        var parts = [payment.categoryName, "следующий ~\(Self.day(payment.nextDay))"].compactMap { $0 }
        if payment.rose {
            parts.append("в последний раз \(MoneyText.format(minor: payment.lastMinor, currency: payment.currency))")
        }
        return parts.joined(separator: " · ")
    }

    private static let months = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября",
                                 "октября", "ноября", "декабря"]

    /// «15 декабря».
    static func day(_ text: String) -> String {
        let parts = text.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, (1...12).contains(parts[1]) else { return text }
        return "\(parts[2]) \(months[parts[1] - 1])"
    }
}
