import SwiftUI

/// «Нужно внимание» of Home (#815): one card of lines instead of a card each — «Проверить N записей», what waits in the
/// queue, and the nearest regular payments of «Скоро» (two at most). Nothing to look at — no card.
struct HomeAttentionCard: View {
    let review: HomeReview
    /// «2 в очереди»; `nil` — nothing waits.
    let queued: String?
    let soon: [RegularSoon]
    let openReview: () -> Void
    let openQueue: () -> Void
    /// «Сверить с банком» (#938): a week and more since the last statement — `nil` when not due.
    var openStatement: (() -> Void)? = nil
    /// «Сколько сейчас на счёте?» (#939): a new person's account at zero, no records yet — the bank's figure starts it.
    var opening: Opening? = nil
    /// «Включить уведомления» (#939): asked here, after the first record, not right after the sign-in.
    var enableNotices: (() -> Void)? = nil

    struct Opening {
        let account: String
        let open: () -> Void
    }

    /// Payments of «Скоро» shown.
    static let soonLimit = 2

    /// Whether the card shows at all.
    static func shows(
        review: HomeReview, queued: String?, soon: [RegularSoon], statementDue: Bool = false, opening: Bool = false,
        notices: Bool = false
    ) -> Bool {
        !review.isEmpty || queued != nil || !soon.isEmpty || statementDue || opening || notices
    }

    /// The account whose balance a new person is asked for (#939): nothing written yet, the account shown large (or the
    /// first) at zero and not checked on this screen. Kapelka counts from it — without it the balance stays 0 till
    /// «Сверить» is found on the card.
    static func openingAccount(
        card: HomeSummary.Card, hasRecords: Bool, checked: (String) -> Bool
    ) -> HomeSummary.AccountLine? {
        guard !hasRecords, let account = card.main ?? card.accounts.first else { return nil }
        return account.balanceMinor == 0 && !checked(account.id) ? account : nil
    }

    /// The notifications line (#939): iOS has not asked yet and something is written — then the question has a reason.
    static func asksNotices(notDetermined: Bool, hasRecords: Bool) -> Bool {
        notDetermined && hasRecords
    }

    /// «Сверить с банком» is due (#938): a week since the last statement checked, or — never checked — once there are
    /// records to check. The weekly reminder (#897) says the same on Sunday evening; the line waits here till it is done.
    static func statementDue(lastReview: Date?, hasRecords: Bool, now: Date) -> Bool {
        guard let lastReview else { return hasRecords }
        return now.timeIntervalSince(lastReview) >= 7 * 24 * 60 * 60
    }

    var body: some View {
        TabSection {
            SectionHeader("Нужно внимание")
        } content: {
            VStack(spacing: 0) {
                if let opening {
                    Button(action: opening.open) {
                        HomeAttentionLine(
                            icon: .symbol("creditcard", background: .track, ink: .ink),
                            title: "Сколько сейчас на счёте?", caption: "\(opening.account) · впишите остаток из банка",
                            chevron: true
                        )
                    }
                    .buttonStyle(.rowPress)
                    .accessibilityHint("Вписать остаток")
                }
                if !review.isEmpty {
                    if opening != nil {
                        divider
                    }
                    Button(action: openReview) {
                        HomeAttentionLine(
                            icon: .symbol("checklist", background: .track, ink: .ink),
                            title: review.line, caption: review.caption, chevron: true
                        )
                    }
                    .buttonStyle(.rowPress)
                    .accessibilityHint("Открыть список")
                }
                if let queued {
                    if opening != nil || !review.isEmpty {
                        divider
                    }
                    Button(action: openQueue) {
                        HomeAttentionLine(
                            icon: .symbol("clock", background: .track, ink: .ink), title: queued,
                            caption: "Суммы появятся, когда сервер разберёт записи", chevron: true
                        )
                    }
                    .buttonStyle(.rowPress)
                    .accessibilityHint("Открыть запись")
                }
                if let openStatement {
                    if opening != nil || !review.isEmpty || queued != nil {
                        divider
                    }
                    Button(action: openStatement) {
                        HomeAttentionLine(
                            icon: .symbol("doc.text.magnifyingglass", background: .track, ink: .ink),
                            title: "Сверить с банком", caption: "Выписка найдёт переводы и оплаты мимо Apple Pay",
                            chevron: true
                        )
                    }
                    .buttonStyle(.rowPress)
                    .accessibilityHint("Открыть сверку по выписке")
                }
                if let enableNotices {
                    if opening != nil || !review.isEmpty || queued != nil || openStatement != nil {
                        divider
                    }
                    Button(action: enableNotices) {
                        HomeAttentionLine(
                            icon: .symbol("bell", background: .track, ink: .ink),
                            title: "Включить уведомления", caption: "Скажем, когда оплата записана или ждёт ответа",
                            chevron: true
                        )
                    }
                    .buttonStyle(.rowPress)
                    .accessibilityHint("iOS спросит разрешение")
                }
                ForEach(Array(soon.prefix(Self.soonLimit).enumerated()), id: \.element.id) { index, payment in
                    let above = opening != nil || !review.isEmpty || queued != nil || openStatement != nil
                        || enableNotices != nil
                    if index > 0 || above {
                        divider
                    }
                    HomeAttentionLine(
                        icon: .letter(payment.letter, background: .pastel(payment.color)), title: payment.name,
                        caption: "Скоро · \(payment.when)", amount: payment.amount
                    )
                }
            }
            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: PastelRadius.card, style: .continuous))
            // A pressed row lights up to the card's corners, not past them (#824)
            .clipShape(RoundedRectangle(cornerRadius: PastelRadius.card, style: .continuous))
        }
    }

    private var divider: some View {
        Divider().padding(.leading, 68)
    }
}

/// A line of «Нужно внимание»: a 40 pt circle, the title and the caption, then the amount or the chevron.
struct HomeAttentionLine: View {
    enum Icon {
        case symbol(String, background: PastelColor, ink: PastelColor)
        case letter(String, background: PastelColor)
    }

    let icon: Icon
    let title: String
    let caption: String
    var amount: String?
    var chevron = false

    @Environment(\.dynamicTypeSize) private var typeSize

    private var stacked: Bool { typeSize.isAccessibilitySize }

    private func amountText(_ amount: String) -> some View {
        Text(amount)
            .font(.subheadline.weight(.heavy).monospacedDigit())
            .foregroundStyle(PastelColor.ink.color)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
    }

    var body: some View {
        HStack(spacing: 12) {
            circle
                .frame(width: 40, height: 40)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.body.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .lineLimit(2)
                Text(caption)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
                // With accessibility type the amount goes under the words: beside them both broke
                if let amount, stacked {
                    amountText(amount)
                }
            }
            Spacer(minLength: 8)
            if let amount, !stacked {
                amountText(amount)
            }
            if chevron {
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(PastelColor.muted.color)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(minHeight: 64)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var circle: some View {
        switch icon {
        case let .symbol(name, background, ink):
            Image(systemName: name)
                .font(.body.weight(.semibold))
                .foregroundStyle(ink.color)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(background.color, in: Circle())
        case let .letter(letter, background):
            Text(letter)
                .font(.subheadline.weight(.bold))
                .foregroundStyle(PastelColor.pastelInk.color)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(background.color, in: Circle())
        }
    }
}
