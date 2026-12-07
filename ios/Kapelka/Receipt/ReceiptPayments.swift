import Foundation

/// An Apple Pay payment of the phone's queue that a receipt's operation is (#629). The server's review cannot see it:
/// it never reached the server. Writing the receipt as well would make the payment twice.
enum ReceiptPayment: Equatable, Sendable {
    /// «Не отправлено · Wallet передал сумму 0» (#398): the receipt gives the amount — it goes into this payment, which
    /// is sent as any payment, with its `clientId`.
    case zeroAmount(Capture)
    /// A payment with the receipt's amount still waiting to be sent (no connection, the PC asleep): it will be written
    /// by itself.
    case waiting(Capture)

    var capture: Capture {
        switch self {
        case let .zeroAmount(capture), let .waiting(capture): capture
        }
    }
}

/// Which payment of the queue a receipt's purchase is: the same card — the account of its Wallet card is the account
/// the receipt's card has (#628 memory), or its name holds the four digits — and a moment within minutes. A side that
/// does not name its card does not rule the payment out: the screen shows the match and the user can say «другая».
enum ReceiptPayments {
    /// Wallet's automation runs seconds after the payment; the bank's clock and the phone's differ by minutes.
    static let window: TimeInterval = 15 * 60

    private static let zeroReasons: Set<String> = [
        WalletAmount.Problem.zero.reason(wallet: ""), WalletAmount.Problem.missing.reason(wallet: ""),
        // The words of a payment kept on the phone before #734
        "Wallet передал сумму 0 — запишите в Mini App", "Wallet не передал сумму — запишите в Mini App",
    ]

    /// - Parameters:
    ///   - accountId: the account the review gave the operation's card.
    ///   - accountOfCard: the account id of a Wallet card in the settings («Карты → счета»).
    static func match(
        _ operation: StatementOperation,
        accountId: String?,
        in captures: [Capture],
        accountOfCard: (String) -> String?
    ) -> ReceiptPayment? {
        guard operation.source == "receipt", !operation.isCredit, operation.kind == "purchase", operation.currency == "UZS",
              let moment = moment(of: operation.occurredAt)
        else { return nil }
        let candidates = captures.compactMap { capture -> (ReceiptPayment, sameCard: Bool, distance: TimeInterval)? in
            guard let payment = capture.payment else { return nil }
            let distance = abs(capture.capturedAt.timeIntervalSince(moment))
            guard distance <= window else { return nil }
            let card = sameCard(payment.card, operation: operation, accountId: accountId, accountOfCard: accountOfCard)
            guard card != false else { return nil }
            if isZero(capture) { return (.zeroAmount(capture), card == true, distance) }
            let waits = capture.state == .pending || capture.state == .stuck
            if waits, payment.currency == "UZS", payment.amountMinor == operation.amountMinor {
                return (.waiting(capture), card == true, distance)
            }
            return nil
        }
        // A payment of the same card first, then the nearest
        return candidates.min { lhs, rhs in
            lhs.sameCard != rhs.sameCard ? lhs.sameCard : lhs.distance < rhs.distance
        }?.0
    }

    /// Refused on the phone because Wallet gave no amount or 0 — not another currency or an amount too large.
    static func isZero(_ capture: Capture) -> Bool {
        guard let payment = capture.payment, capture.state == .rejected, payment.amount == nil, payment.currency == nil else {
            return false
        }
        return zeroReasons.contains(capture.rejection ?? "")
    }

    /// `true` — the same card; `false` — another; `nil` — one side does not say.
    private static func sameCard(
        _ walletCard: String?, operation: StatementOperation, accountId: String?, accountOfCard: (String) -> String?
    ) -> Bool? {
        guard let walletCard else { return nil }
        if let last4 = operation.cardLast4, walletCard.contains(last4) { return true }
        guard let accountId, let walletAccount = accountOfCard(walletCard) else { return nil }
        return walletAccount == accountId
    }

    /// `2026-12-03T09:15:04+05:00` as a moment.
    static func moment(of occurredAt: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        if let date = formatter.date(from: occurredAt) { return date }
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: occurredAt)
    }
}
