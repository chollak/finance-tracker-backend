import Foundation

/// One line of the queue's list on «Записать» (FT-220): what is not on the server yet or never will be — when it was
/// said, what it says, and why it is here. A written record is in «Записи», with what the server has now.
struct CaptureRow: Identifiable, Equatable {
    enum Kind: Equatable, Sendable {
        case waiting
        /// Its request is out now.
        case sending
        /// The server found no amount or operation in the phrase.
        case notFound
        /// The server refused the record (400).
        case error
        /// «Не уходит» (#610): Kapelka failed on it `CaptureQueue.internalErrorLimit` times.
        case stuck

        /// Plain signs: the circle around them is `CaptureSign`'s (#652).
        var systemImage: String {
            switch self {
            case .waiting: "clock"
            case .sending: "arrow.up"
            case .notFound: "questionmark"
            case .error: "xmark"
            case .stuck: "exclamationmark.triangle"
            }
        }
    }

    let id: UUID
    let kind: Kind
    /// «Ждёт · 14:32», «Не нашёл операцию · 14:32», «Ждёт · 14:32 · Apple Pay».
    let status: String
    /// The phrase, or the payment as Wallet gave it.
    let text: String
    /// Why the server refused it.
    let reason: String?
    /// A payment as Wallet gave it, not a phrase: nothing to put back into the field.
    var isPayment = false

    /// Only a waiting record is deleted on the phone: one on its way may already be written.
    var canDelete: Bool { kind == .waiting }

    /// «Убрать»: the server wrote nothing for it, so it only leaves the phone (FT-220).
    var canDismiss: Bool { kind == .notFound || kind == .error }

    /// «Исправить» (#923): a phrase the server wrote nothing for goes back into the field to be said again — the row
    /// leaves the list, as with «Убрать».
    var canEdit: Bool { canDismiss && !isPayment && !text.isEmpty }

    /// «Отправить ещё раз» and «Убрать» under a record that does not go (#610). Its «Убрать» deletes it as a waiting
    /// one is deleted: the server may have written it, and the note says so (`deleteNote`).
    var canRetry: Bool { kind == .stuck }
    var canRemove: Bool { kind == .stuck }

    /// Why a record does not go (#610): under it on «Записать» and on the card.
    static let stuckText = "Сервер \(CaptureQueue.internalErrorLimit) раз ответил ошибкой"

    /// What the swipe «Удалить» says (FT-220): `removed` — the record as the queue took it off the phone, `nil` when its
    /// request went out between the swipe and the tap. `nil` — nothing to say.
    static func deleteNote(_ removed: Capture?) -> String? {
        guard let removed else { return "Запись уже отправляется — если сервер её запишет, удалите её в «Записях»" }
        // A timeout says nothing about whether the server wrote it; «Записи» show what it wrote. Without a network it
        // never left the phone (FT-256)
        return removed.mayBeOnServer ? "Удалено. Запись уже уходила на сервер — проверьте «Записи»" : nil
    }

    /// What VoiceOver hears after the swipe «Удалить» (#346): the words under the field — a note or «Не удалилось: …»;
    /// none — the card's «Удалено с телефона» for the same delete, since nothing on the screen says the row went.
    static func deleteSpeech(note: String?) -> String {
        note ?? LastPhrase.removedText
    }

    /// The rows of «Записать»: waiting, sending, refused, «не нашёл операцию» — newest first. «Не нашёл операцию» wrote
    /// nothing on the server, so it stays here. `excluding`: the phrase of the card above (FT-252) — one answer on the
    /// screen once.
    static func needingAttention(
        _ captures: [Capture],
        sendingId: UUID?,
        now: Date,
        calendar: Calendar,
        excluding: UUID? = nil
    ) -> [CaptureRow] {
        let time = TimeOfInput(now: now, calendar: calendar)
        return captures
            // A ready record waiting is in «Записи» and Home already (#655): only a refused or stuck one is here — and
            // not one taken back: the person is done with it (#674)
            .filter { $0.clientId != excluding && !($0.record != nil && ($0.state == .pending || $0.undone)) }
            .sorted { $0.capturedAt > $1.capturedAt }
            .compactMap { capture in
                let kind = capture.clientId == sendingId ? .sending : kind(of: capture)
                return kind.map { row(for: capture, kind: $0, time: time) }
            }
    }

    private static func row(for capture: Capture, kind: Kind, time: TimeOfInput) -> CaptureRow {
        let said = capture.payment?.line ?? capture.text
        let label: String
        switch kind {
        case .waiting:
            label = "Ждёт"
        case .sending:
            label = "Отправляю"
        case .notFound:
            label = capture.reply?.title ?? "Не нашёл операцию"
        case .error:
            // Refused by the phone itself: another currency, no amount
            label = capture.payment != nil && capture.attempts == 0 ? "Не отправлено" : "Ошибка"
        case .stuck:
            label = "Не уходит"
        }
        let status = [label, time.shown(capture.capturedAt), capture.payment == nil ? nil : "Apple Pay"]
        return CaptureRow(
            id: capture.clientId,
            kind: kind,
            status: status.compactMap { $0 }.joined(separator: " · "),
            text: said,
            reason: reason(of: capture, kind: kind),
            isPayment: capture.payment != nil
        )
    }

    private static func reason(of capture: Capture, kind: Kind) -> String? {
        switch kind {
        case .error: RejectionText.shown(for: capture.rejection)
        case .stuck: stuckText
        case .waiting, .sending, .notFound: nil
        }
    }

    /// `nil` — written: its place is «Записи», not «Записать».
    private static func kind(of capture: Capture) -> Kind? {
        switch capture.state {
        case .pending: .waiting
        case .rejected: .error
        case .stuck: .stuck
        // A command the assistant answered (#896) is the card's, not «не нашёл»
        case .sent: capture.reply?.status == .noTransaction && capture.reply?.assistant == nil ? .notFound : nil
        }
    }
}

/// «14:32» today, «29 окт., 14:32» on another day.
private struct TimeOfInput {
    let now: Date
    let calendar: Calendar
    let clock: DateFormatter
    let day: DateFormatter

    init(now: Date, calendar: Calendar) {
        self.now = now
        self.calendar = calendar
        clock = Self.formatters.formatter(template: "HH:mm", calendar: calendar)
        day = Self.formatters.formatter(template: "d MMM HH:mm", calendar: calendar)
    }

    func shown(_ date: Date) -> String {
        calendar.isDate(date, inSameDayAs: now) ? clock.string(from: date) : day.string(from: date)
    }

    /// Made once per template and calendar (#652): the rows are worked out on every change of the queue, and a
    /// `DateFormatter` with a template is slow to make.
    private static let formatters = DateFormatters()
}

/// `DateFormatter`s by template and calendar, kept: `DateFormatter` is safe to share across threads since iOS 7.
private final class DateFormatters: @unchecked Sendable {
    private let lock = NSLock()
    private var made: [String: DateFormatter] = [:]

    func formatter(template: String, calendar: Calendar) -> DateFormatter {
        let key = "\(template)|\(calendar.identifier)|\(calendar.timeZone.identifier)"
        return lock.withLock {
            if let formatter = made[key] {
                return formatter
            }
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "ru_RU")
            formatter.calendar = calendar
            formatter.timeZone = calendar.timeZone
            formatter.setLocalizedDateFormatFromTemplate(template)
            made[key] = formatter
            return formatter
        }
    }
}
