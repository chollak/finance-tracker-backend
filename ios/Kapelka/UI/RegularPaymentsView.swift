import SwiftUI

/// «Регулярные платежи» (#719): what comes back every month — subscriptions, rent, internet — found in the copy, the
/// next one first, with the usual sum of a month on top. Pushed from «Аналитика»; a row opens the payment: its charges,
/// «Напоминать накануне», «Это не регулярный» (UX audit 2026-12-06).
struct RegularPaymentsView: View {
    let load: () async -> [RegularPayment]
    var records: RecordsList?
    var choices: (any RegularChoicesMemory)?

    @State private var payments: [RegularPayment]?

    var body: some View {
        List {
            if let payments, !payments.isEmpty {
                Section {
                    ForEach(payments) { payment in
                        NavigationLink {
                            RegularPaymentDetailView(payment: payment, records: records, choices: choices) {
                                self.payments?.removeAll { $0.id == payment.id }
                            }
                        } label: {
                            RegularPaymentRow(payment: payment)
                        }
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
        // The footer clears «Записать…» over the bottom (UX audit 2026-12-06)
        .contentMargins(.bottom, 72, for: .scrollContent)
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

/// One regular payment: the usual sum, the next day, every charge found (a tap opens its record), the reminder the day
/// before, and «Это не регулярный» — a taxi taken every month is no subscription.
struct RegularPaymentDetailView: View {
    let payment: RegularPayment
    var records: RecordsList?
    var choices: (any RegularChoicesMemory)?
    let dismissed: () -> Void

    @State private var reminds = true
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text(MoneyText.format(minor: payment.amountMinor, currency: payment.currency))
                        .font(.title.weight(.heavy).monospacedDigit())
                        .foregroundStyle(PastelColor.ink.color)
                    Text("обычно раз в месяц · \(RegularPaymentRow.next(payment.nextDay, today: TashkentDay.of(Date())))")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(PastelColor.muted.color)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .textCase(nil)
                .listRowBackground(Color.clear)
                .accessibilityElement(children: .combine)
            }
            if choices != nil {
                Section {
                    Toggle("Напоминать накануне", isOn: $reminds)
                        .frame(minHeight: 44)
                        .onChange(of: reminds) { _, on in choices?.setReminds(payment.id, on) }
                } footer: {
                    Text("Уведомление в 10:00 за день до платежа.")
                }
            }
            Section("Списания") {
                ForEach(payment.charges) { charge in
                    Button {
                        records?.openCard(for: charge.recordId, place: .analytics)
                    } label: {
                        HStack {
                            Text(RegularPaymentRow.day(charge.day))
                                .foregroundStyle(PastelColor.ink.color)
                            Spacer()
                            Text(MoneyText.format(minor: charge.amountMinor, currency: payment.currency))
                                .font(.body.weight(.semibold).monospacedDigit())
                                .foregroundStyle(PastelColor.ink.color)
                        }
                        .frame(minHeight: 44)
                    }
                    .buttonStyle(.plain)
                    .disabled(records == nil)
                    .accessibilityHint(records == nil ? "" : "Открыть запись")
                }
            }
            if let choices {
                Section {
                    Button("Это не регулярный платёж") {
                        choices.dismiss(payment.id)
                        dismissed()
                        dismiss()
                    }
                    .foregroundStyle(.red)
                    .frame(minHeight: 44)
                } footer: {
                    Text("Пропадёт из списка, из «Скоро» на главной и из напоминаний. Записи останутся.")
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle(payment.name)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { reminds = choices?.read().muted.contains(payment.id) != true }
    }
}

struct RegularPaymentRow: View {
    let payment: RegularPayment
    /// Today in Tashkent, `YYYY-MM-DD`: a next day already gone reads «ждали», not «следующий» (#964).
    var today = TashkentDay.of(Date())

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
        var parts = [payment.categoryName, Self.next(payment.nextDay, today: today)].compactMap { $0 }
        if payment.rose {
            parts.append("в последний раз \(MoneyText.format(minor: payment.lastMinor, currency: payment.currency))")
        }
        return parts.joined(separator: " · ")
    }

    private nonisolated static let months = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября",
                                 "октября", "ноября", "декабря"]

    /// «следующий ~15 января»; a day before today — «ждали ~7 декабря»: the payment did not come, and a past date
    /// called «следующий» read as a mistake (#964, design-skills audit). Both days are `YYYY-MM-DD`.
    nonisolated static func next(_ nextDay: String, today: String) -> String {
        (nextDay < today ? "ждали ~" : "следующий ~") + day(nextDay)
    }

    /// «15 декабря».
    nonisolated static func day(_ text: String) -> String {
        let parts = text.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, (1...12).contains(parts[1]) else { return text }
        return "\(parts[2]) \(months[parts[1] - 1])"
    }
}
