import Foundation

/// One phrase typed or said on the phone, or one payment from Wallet. It is on disk before the first attempt to send
/// it and leaves the pending ones only when the server answered (FT-161, «Как устроено»).
struct Capture: Codable, Equatable, Identifiable, Sendable {
    enum State: String, Codable, Sendable {
        /// Waits on the phone.
        case pending
        /// The server took it (2xx); `reply` is what it said and wrote (`CaptureReply`).
        case sent
        /// The server refused the record itself (400); never sent again.
        case rejected
        /// «Не уходит» (#610): Kapelka answered `500 INTERNAL_ERROR` `CaptureQueue.internalErrorLimit` times. Not
        /// sent by itself, so it does not hold the records after it; «Отправить ещё раз» makes it pending again.
        case stuck

        // A state a newer build wrote reads as «Не уходит» (#610): not sent by itself, still on the screen with
        // «Отправить ещё раз» and «Убрать» — not a file moved aside with every waiting record in it
        init(from decoder: any Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Self(rawValue: raw) ?? .stuck
        }
    }

    /// `clientId` of `POST /api/quick-capture`: a repeat with it writes nothing new (FT-106).
    let clientId: UUID
    /// The phrase; empty for a payment: it has no phrase and goes out as fields (`CaptureClient`, `PaymentBody`). A
    /// ready record keeps its line here (`ReadyRecord.line`), for the rows and the journal; it goes out as fields too.
    let text: String
    /// The moment of input; the server counts «сегодня» and «вчера» from it (FT-175).
    let capturedAt: Date
    /// The phone's time zone at input, so `capturedAt` goes out with the offset the person had then.
    let timeZoneIdentifier: String
    /// A payment from Wallet (FT-179), sent to `POST /api/quick-capture/payment`; `nil` for a phrase.
    let payment: Payment?
    /// A ready record (#655), sent to `POST /api/quick-capture/record`; `nil` for a phrase or a payment.
    let record: ReadyRecord?
    var state: State = .pending
    var attempts = 0
    /// The server may have written it already (FT-256): a request got no answer to trust after it had left the phone —
    /// a timeout, 5xx, a page not Kapelka's, the connection lost on the way, a request cut short. No network on the
    /// phone, a connection never made, 429, 401 and 403 wrote nothing. Deleting a waiting record on the phone tells
    /// «уже уходила на сервер» by it.
    var mayBeOnServer = false
    /// Kapelka's own `500 INTERNAL_ERROR` answers to it since it was added or sent again (#610). No network, a proxy's
    /// 502 and 429 are passing and do not count; «Отправить ещё раз» starts it from zero.
    var internalErrors = 0
    var reply: CaptureReply?
    var rejection: String?
    /// A ready record (#655) the person took back while the server may have written it already (`mayBeOnServer`): it
    /// goes once more — a repeat with its `clientId` answers with the first record — and what the answer names is
    /// deleted then. Meanwhile it is counted nowhere.
    var undone = false
    /// Launches that gave a taken-back chip that does not go its tries anew (#679, `CaptureQueue.revivingUndone`).
    var revivals = 0
    /// The records of a taken-back chip's answer still to be deleted (#679): the answer came with no copy's owner — signed
    /// out, or the copy not loaded yet — so no session to delete them with. They go into the queue once a copy has an
    /// owner (`CaptureQueue.queueOwedDeletions`).
    var owedDeletions: [String] = []

    var id: UUID { clientId }

    init(
        clientId: UUID, text: String, capturedAt: Date, timeZoneIdentifier: String, payment: Payment? = nil,
        record: ReadyRecord? = nil
    ) {
        self.clientId = clientId
        self.text = text
        self.capturedAt = capturedAt
        self.timeZoneIdentifier = timeZoneIdentifier
        self.payment = payment
        self.record = record
    }

    // A missing key takes its default: a record that does not decode is left out of the queue (`QueueState`), and
    // the record is lost with it
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        clientId = try container.decode(UUID.self, forKey: .clientId)
        text = try container.decode(String.self, forKey: .text)
        capturedAt = try container.decode(Date.self, forKey: .capturedAt)
        timeZoneIdentifier = try container.decode(String.self, forKey: .timeZoneIdentifier)
        state = try container.decodeIfPresent(State.self, forKey: .state) ?? .pending
        attempts = try container.decodeIfPresent(Int.self, forKey: .attempts) ?? 0
        // No flag kept: any attempt counts — «уже уходила на сервер» is the safe side when nothing says otherwise
        mayBeOnServer = try container.decodeIfPresent(Bool.self, forKey: .mayBeOnServer) ?? (attempts > 0)
        // A file of a build before #610: no count kept, so none
        internalErrors = try container.decodeIfPresent(Int.self, forKey: .internalErrors) ?? 0
        reply = try container.decodeIfPresent(CaptureReply.self, forKey: .reply)
        rejection = try container.decodeIfPresent(String.self, forKey: .rejection)
        payment = try container.decodeIfPresent(Payment.self, forKey: .payment)
        record = try container.decodeIfPresent(ReadyRecord.self, forKey: .record)
        undone = try container.decodeIfPresent(Bool.self, forKey: .undone) ?? false
        revivals = try container.decodeIfPresent(Int.self, forKey: .revivals) ?? 0
        owedDeletions = try container.decodeIfPresent([String].self, forKey: .owedDeletions) ?? []
    }
}

enum CaptureTextError: Error, Equatable {
    case empty
    case tooLong
}

enum CaptureText {
    /// The server's limit on `text` (`docs/QUICK_CAPTURE_API.md`), in UTF-16 units like JavaScript's `length`.
    static let maxLength = 2000

    static func validated(_ raw: String) throws(CaptureTextError) -> String {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { throw .empty }
        guard text.utf16.count <= maxLength else { throw .tooLong }
        return text
    }

    /// What a phrase typed on «Записать» could not do, under the field and for VoiceOver alike (#543); `nil` — nothing
    /// to say: an empty phrase is not saved, and the button is off for it anyway.
    static func problem(_ error: any Error) -> String? {
        switch error {
        case CaptureTextError.empty: nil
        case CaptureTextError.tooLong: "Длиннее \(maxLength) символов — сократите"
        default: "Не сохранилось на телефоне: \(error.localizedDescription)"
        }
    }
}
