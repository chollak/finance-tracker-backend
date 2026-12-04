import Foundation

/// The amount of the record card (#653) as the system's decimal keypad types it: сумы whole, dollars with at most two
/// digits after a comma (`Keypad.md`), digit groups by a space as it is typed, the server's limit
/// (`MAX_RECORD_AMOUNT_MINOR`, #422). Integer arithmetic only.
enum AmountEntry {
    /// 1 000 000 000 сум or dollars, in minor units: the server refuses more.
    static let maxMinor = 100_000_000_000
    /// «Сумма больше 1 000 000 000», the words of manual entry in the Mini App (#422, #577).
    static let tooLarge = "Сумма больше 1\(MoneyText.nonBreakingSpace)000\(MoneyText.nonBreakingSpace)000\(MoneyText.nonBreakingSpace)000"
    /// More whole digits than this is never a record's amount: the field stops taking them.
    private static let maxWholeDigits = 12

    /// What the field shows of what was typed: digits grouped, one comma for dollars with two digits after it at most;
    /// a comma or a dot for сумы is dropped, leading zeros too.
    static func formatted(_ typed: String, currency: String) -> String {
        let (whole, fraction) = parts(typed, currency: currency)
        let grouped = whole.isEmpty ? "" : MoneyText.grouped(UInt(whole) ?? 0)
        guard let fraction else { return grouped }
        return "\(grouped.isEmpty ? "0" : grouped),\(fraction)"
    }

    /// The amount in minor units; `nil` — nothing or zero typed.
    static func minor(_ typed: String, currency: String) -> Int? {
        let (whole, fraction) = parts(typed, currency: currency)
        let units = Int(whole) ?? 0
        let cents = currency == "UZS" ? 0 : Int((fraction ?? "").padding(toLength: 2, withPad: "0", startingAt: 0)) ?? 0
        let minor = units * 100 + cents
        return minor > 0 ? minor : nil
    }

    /// The field's text for an amount already written: «145 000», «12,5».
    static func text(of minor: Int, currency: String) -> String {
        let magnitude = minor.magnitude
        guard currency != "UZS" else { return formatted(String((magnitude + 50) / 100), currency: currency) }
        let cents = magnitude % 100
        let fraction = cents == 0 ? "" : cents % 10 == 0 ? ",\(cents / 10)" : ",\(cents < 10 ? "0" : "")\(cents)"
        return formatted("\(magnitude / 100)\(fraction)", currency: currency)
    }

    /// What «Готово» says and whether it saves: an empty field asks for an amount, one over the limit says so.
    static func save(_ minor: Int?) -> (label: String, ready: Bool) {
        guard let minor else { return ("Введите сумму", false) }
        guard minor <= maxMinor else { return (tooLarge, false) }
        return ("Готово", true)
    }

    private static func parts(_ typed: String, currency: String) -> (whole: String, fraction: String?) {
        var whole = ""
        var fraction: String?
        for character in typed {
            if character == "," || character == "." {
                if currency != "UZS", fraction == nil { fraction = "" }
            } else if character.isASCII, character.isNumber {
                if fraction != nil {
                    if fraction!.count < 2 { fraction!.append(character) }
                } else if whole.count < maxWholeDigits {
                    whole.append(character)
                }
            }
        }
        while whole.hasPrefix("0") { whole.removeFirst() }
        return (whole, fraction)
    }
}

/// «Пересчитать» after a move to an account of another currency (`TxnSheet.md`): the number stays — money never changes
/// currency silently — and the amount converted from the one first written is offered (`recalculationAfterMove`).
struct Recalculation: Equatable, Sendable {
    /// The amount as it was before the first move: every offer is converted from it.
    let originCurrency: String
    let originMinor: Int
    /// In the record's new currency.
    let amountMinor: Int

    /// The offer after a move from `currency` to `target`. Within one currency the offer stays; back to the first
    /// currency the number is the one written — nothing to offer; without a rate nothing either.
    static func after(
        move amountMinor: Int,
        from currency: String,
        to target: String,
        offered: Recalculation?,
        usdRateMinor: Int?
    ) -> Recalculation? {
        guard target != currency else { return offered }
        let originCurrency = offered?.originCurrency ?? currency
        let originMinor = offered?.originMinor ?? amountMinor
        guard originCurrency != target, let rate = usdRateMinor, rate > 0 else { return nil }
        let converted = target == "USD"
            ? usdMinor(uzsMinor: originMinor, rateMinor: rate)
            : MoneyBook.uzsMinor(usdMinor: originMinor, rateMinor: rate)
        return Recalculation(originCurrency: originCurrency, originMinor: originMinor, amountMinor: converted)
    }

    /// Tiyin → cents at the rate (сум×100 per dollar), half away from zero (`uzsToUsdMinor`).
    static func usdMinor(uzsMinor: Int, rateMinor: Int) -> Int {
        let numerator = uzsMinor.magnitude * 100
        let rate = rateMinor.magnitude
        let cents = numerator / rate + ((numerator % rate) * 2 >= rate ? 1 : 0)
        return uzsMinor < 0 ? -Int(cents) : Int(cents)
    }

    /// «Пересчитать: 11,46 USD», or the converted amount is over the server's limit and the button is off (#583).
    func label(currency: String) -> (text: String, ready: Bool) {
        guard amountMinor <= AmountEntry.maxMinor else {
            return ("Пересчёт больше 1\(MoneyText.nonBreakingSpace)000\(MoneyText.nonBreakingSpace)000\(MoneyText.nonBreakingSpace)000", false)
        }
        return ("Пересчитать: \(MoneyText.format(minor: amountMinor, currency: currency))", true)
    }

    static let note = "Валюта сменилась, число осталось прежним"
}
