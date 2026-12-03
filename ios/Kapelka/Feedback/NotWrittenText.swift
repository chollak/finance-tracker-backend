import Foundation

/// What the server did not write of a phrase, in the words the card «Последняя фраза» and the notifications share
/// (#558): named without an amount (FT-123) and refused for what it says (#299). The reasons are the server's ack's
/// (`buildCaptureAck.ts`); the Mini App says the same with «напишите» for «скажите».
enum NotWrittenText {
    /// «с суммой» on one line: the preposition never ends a line (#558).
    static let withAmount = "с\u{00A0}суммой"

    /// «Не записал: машина — сумма больше 1 000 000 000», a line per record with a name.
    static func lines(_ items: [CapturedNotWritten]) -> [String] {
        items.compactMap { item in
            let name = item.description.trimmingCharacters(in: .whitespacesAndNewlines)
            return name.isEmpty ? nil : "Не записал: \(name) — \(reason(item))"
        }
    }

    /// «Без суммы, не записал: такси — скажите с суммой» on the card; `nil` when nothing has a name.
    static func withoutAmountLine(_ items: [CapturedWithoutAmount]) -> String? {
        let names = items.map(\.description).filter { !$0.isEmpty }
        return names.isEmpty ? nil : "Без суммы, не записал: \(names.joined(separator: ", ")) — скажите \(withAmount)"
    }

    /// Why, by the server's reason; one this build does not know is said as a refusal. `not_saved` alone is worth
    /// saying again — only it: the rest of the phrase is written, and the queue never sends a written phrase again.
    static func reason(_ item: CapturedNotWritten) -> String {
        switch item.reason {
        case "amount_too_large": "сумма больше 1\u{00A0}000\u{00A0}000\u{00A0}000"
        case "amount_invalid": "сумма должна быть числом больше нуля"
        case "no_account": item.currency == "USD" ? "нет счёта в\u{00A0}долларах" : "нет счёта в\u{00A0}сумах"
        case "not_saved": "не получилось, скажите только это ещё раз"
        default: "запись не прошла проверку"
        }
    }
}
