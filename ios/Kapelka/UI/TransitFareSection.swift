import SwiftUI

/// «Проезд без суммы» of the settings (#734): metro and bus by Apple Pay run the Wallet automation before the bank knows
/// the amount, so Wallet gives neither amount nor merchant. Such a tap is written with this fare and the merchant
/// «Проезд», for review; «Не записывать» keeps it on the phone as before. Chosen here, it is saved at once, like a
/// system setting: the payment that runs next reads it (`CardAccountStore.transitFareMinor`).
struct TransitFareSection: View {
    @AppStorage(CardAccountStore.transitFareKey) private var fare = CardAccountStore.defaultTransitFareSum

    /// Whole сум; 0 — off. The saved fare is offered even when it is none of these.
    static let fares = [0, 1_500, 2_000, 2_500, 3_000, 3_500, 4_000, 5_000]

    var body: some View {
        Section {
            Picker("Проезд без суммы", selection: $fare) {
                ForEach(Self.choices(saved: fare), id: \.self) { value in
                    Text(Self.label(value)).tag(value)
                }
            }
        } footer: {
            Text("Метро и автобус: Wallet не передаёт сумму. Kapelka запишет поездку с этой суммой "
                + "и пометкой «Проверить».")
        }
    }

    static func choices(saved: Int) -> [Int] {
        fares.contains(saved) ? fares : (fares + [saved]).sorted()
    }

    static func label(_ sum: Int) -> String {
        sum > 0 ? MoneyText.format(minor: sum * 100, currency: PaymentCurrency.uzs.rawValue) : "Не записывать"
    }
}
