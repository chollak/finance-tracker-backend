import Foundation
import os

/// Where to send and with what: the address of the PC in the tailnet and `SHORTCUT_CAPTURE_TOKEN`.
struct ServerConfiguration: Equatable, Sendable {
    let baseURL: URL
    /// The Shortcut's token (`SHORTCUT_CAPTURE_TOKEN`): the owner's phone. Without it the session signs the capture in.
    let token: String?
    /// The session of the sign-in through Telegram (#939): any person's phone, no token to type. The server takes it on
    /// the same routes (`allowShortcutCapture` → `writeAsSignedInUser`) and writes for the signed-in person.
    var session: String? = nil
    /// When this build's signature expires (#450, `AppSignature`); nil for a build without a profile.
    var signatureExpires: Date? = nil
}

extension URLRequest {
    /// The token, and the signature date with it: the server keeps the date only for the token's owner (#450). Without a
    /// token — the session's cookie (#939).
    mutating func signIn(with configuration: ServerConfiguration) {
        if let token = configuration.token {
            setValue(token, forHTTPHeaderField: "X-Shortcut-Capture-Token")
        } else if let session = configuration.session {
            send(.session, value: session)
        }
        if let expires = configuration.signatureExpires {
            setValue(AppSignature.headerValue(expires), forHTTPHeaderField: AppSignature.header)
        }
    }
}

/// What one attempt to send a record ended with.
enum SendOutcome: Equatable, Sendable {
    case sent(CaptureReply)
    /// No network, timeout, 5xx, 429 and anything unexpected: the record waits. `after` — the server's `Retry-After`;
    /// `wait` — why, for the card on «Записать» (FT-252); `mayBeOnServer` — the server may have written it all the
    /// same (FT-256, `Capture.mayBeOnServer`).
    case retryLater(after: TimeInterval?, wait: QueueWait, mayBeOnServer: Bool)
    /// Kapelka's own `500 INTERNAL_ERROR` (#610): waits as `retryLater` does — it may be on the server — and is
    /// counted: after `CaptureQueue.internalErrorLimit` of them running the record is «Не уходит».
    case internalError
    /// 401, 403: the token or the owner is wrong; nothing goes out until the settings change.
    case tokenRefused
    /// 400: the server refused this record; it is not sent again.
    case rejected(String)
    /// No address or token yet.
    case notConfigured
}

protocol CaptureSending: Sendable {
    func send(_ capture: Capture) async -> SendOutcome
}

/// `POST /api/quick-capture` for a phrase, `POST /api/quick-capture/payment` for a payment and
/// `POST /api/quick-capture/record` for a ready record (#655), with the Shortcut token
/// (`docs/QUICK_CAPTURE_API.md`).
struct CaptureClient: CaptureSending {
    /// The server parses with OpenAI: up to 20 s and one retry (FT-145), so a short timeout would only cause repeats.
    static let timeout: TimeInterval = 60
    /// 429 without `Retry-After`.
    static let defaultRetryAfter: TimeInterval = 60
    /// A `Retry-After` longer than this would freeze the queue; the AI limit's window is 15 minutes.
    static let maxRetryAfter: TimeInterval = 3600

    private static let logger = Logger(subsystem: "kapelka", category: "capture-client")

    let configuration: @Sendable () -> ServerConfiguration?
    let transport: any HTTPTransport
    /// The Kapelka account the settings map a Wallet card to, read when the payment is sent (FT-179).
    var accountName: @Sendable (String) -> String? = { _ in nil }

    func send(_ capture: Capture) async -> SendOutcome {
        guard let configuration = configuration() else { return .notConfigured }
        let request: URLRequest
        do {
            let account = capture.payment?.card.flatMap(accountName)
            request = try Self.request(for: capture, to: configuration, accountName: account)
        } catch {
            // A payment without an amount is refused when queued and never pending; this only keeps it from looping
            return .rejected("Kapelka не может отправить эту запись — запишите её вручную")
        }
        let outcome: SendOutcome
        do {
            let (data, response) = try await transport.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                return .retryLater(after: nil, wait: .noAnswer, mayBeOnServer: true)
            }
            outcome = Self.outcome(
                status: http.statusCode,
                retryAfter: http.value(forHTTPHeaderField: "Retry-After"),
                body: data,
                bySession: configuration.token == nil
            )
            Self.logger.info(
                "Capture \(capture.clientId, privacy: .public): HTTP \(http.statusCode, privacy: .public)"
            )
        } catch {
            Self.logger.info(
                "Capture \(capture.clientId, privacy: .public): no answer, \(error.localizedDescription, privacy: .public)"
            )
            outcome = .retryLater(after: nil, wait: QueueWait.of(error), mayBeOnServer: Self.mayHaveLeft(error))
        }
        return outcome
    }

    /// Errors met before the request left the phone: the server cannot have written it (FT-256). Not «the connection
    /// was lost» — that may come after the request went out.
    private static let neverSent: Set<URLError.Code> = [
        .notConnectedToInternet,
        .dataNotAllowed,
        .internationalRoamingOff,
        .cannotFindHost,
        .dnsLookupFailed,
        .cannotConnectToHost,
    ]

    /// Anything else may have reached the server before it failed, a request cut short too.
    private static func mayHaveLeft(_ error: any Error) -> Bool {
        guard let code = (error as? URLError)?.code else { return true }
        return !neverSent.contains(code)
    }

    static func request(
        for capture: Capture,
        to configuration: ServerConfiguration,
        accountName: String? = nil
    ) throws -> URLRequest {
        let path = capture.payment != nil ? "api/quick-capture/payment"
            : capture.record != nil ? "api/quick-capture/record" : "api/quick-capture"
        var request = URLRequest(url: configuration.baseURL.appending(path: path))
        request.httpMethod = "POST"
        request.timeoutInterval = timeout
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.signIn(with: configuration)
        if let payment = capture.payment {
            request.httpBody = try JSONEncoder().encode(try PaymentBody(capture, payment, accountName: accountName))
        } else if let record = capture.record {
            request.httpBody = try JSONEncoder().encode(ReadyRecordBody(capture, record))
        } else {
            request.httpBody = try JSONEncoder().encode(RequestBody(capture))
        }
        return request
    }

    /// `bySession` (#939): a 401 / 403 says the session ended — the record waits for the sign-in (`notConfigured`: the
    /// configuration has no session once it is gone), not «the token was refused».
    static func outcome(status: Int, retryAfter: String?, body: Data, bySession: Bool = false) -> SendOutcome {
        switch status {
        case 200..<300:
            guard let reply = try? JSONDecoder().decode(SuccessBody.self, from: body), reply.success else {
                // Not Kapelka's answer (a login page, a proxy): the same clientId makes the next try safe
                return .retryLater(after: nil, wait: .noAnswer, mayBeOnServer: true)
            }
            return .sent(reply.data.reply)
        case 400:
            return .rejected(ServerError(body: body)?.message ?? "Сервер не принял запись")
        case 401, 403:
            return bySession ? .notConfigured : .tokenRefused
        case 429:
            let seconds = retryAfter.flatMap(TimeInterval.init).flatMap { $0.isFinite ? $0 : nil }
            // The limiter answers before the router reads the record (`aiRateLimiter`): nothing written
            let after = min(max(seconds ?? defaultRetryAfter, 0), maxRetryAfter)
            return .retryLater(after: after, wait: .busy, mayBeOnServer: false)
        case 500 where ServerError(body: body)?.code == "INTERNAL_ERROR":
            // Kapelka itself failed on this record, both shapes of the error (#610). A 500 of a proxy or without the
            // code is not Kapelka's word and is not counted
            return .internalError
        default:
            // Every other status: a 5xx (the server may fail after the write), a 3xx (redirects are refused,
            // `RefuseRedirects`), 404 and any other 4xx — another server or a proxy at the address, a server without
            // this route. Unlike 400, 401, 403 and 429, none of them says the record was not written, so it may be on
            // the server (FT-256); the same `clientId` makes the next try safe. On the card — «Сервер не ответил»
            // (`QueueWait.noAnswer`). Kapelka's own error with a code is Kapelka's answer: «Сервер ответил ошибкой»
            // (`QueueWait.serverError`)
            let wait: QueueWait = ServerError(body: body)?.code == nil ? .noAnswer : .serverError
            return .retryLater(after: nil, wait: wait, mayBeOnServer: true)
        }
    }
}

private struct RequestBody: Encodable {
    let text: String
    let clientId: String
    let capturedAt: String
    /// The token's route sets it itself; the session's takes it from here (#939).
    let source = "ios_shortcut"

    init(_ capture: Capture) {
        text = capture.text
        clientId = capture.clientId.uuidString.lowercased()
        capturedAt = CapturedAt.string(capture)
    }
}

/// The fields of a payment (`docs/QUICK_CAPTURE_API.md`, «Payment request»). A `nil` key is not sent at all.
private struct PaymentBody: Encodable {
    let amount: String?
    let currency: String?
    let merchant: String?
    let accountName: String?
    let clientId: String
    let capturedAt: String
    /// `true` only for a transit tap with the fare of the settings, saved by the app before #986; otherwise not sent.
    let needsReview: Bool?
    /// No amount to write (#986): the server writes 0 for «Проверить», with this reason.
    let pendingReason: String?
    /// Wallet's amount in another currency, «12,50 EUR», for the record's note (#986).
    let walletAmount: String?

    /// Throws for a payment that stays on the phone: one never goes out without an amount and its currency, unless
    /// it says why it has none (#986).
    init(_ capture: Capture, _ payment: Payment, accountName: String?) throws(PaymentNotSendable) {
        if let reason = payment.pendingReason {
            amount = nil
            currency = nil
            pendingReason = reason.rawValue
            let wallet = payment.walletAmount.trimmingCharacters(in: .whitespacesAndNewlines)
            walletAmount = reason == .foreignCurrency && !wallet.isEmpty ? String(wallet.prefix(40)) : nil
            needsReview = nil
        } else {
            guard let amount = payment.amount, let currency = payment.currency.flatMap(PaymentCurrency.init(rawValue:)) else {
                throw PaymentNotSendable()
            }
            self.amount = amount
            self.currency = currency.rawValue
            pendingReason = nil
            walletAmount = nil
            needsReview = payment.amountGuessed == true ? true : nil
        }
        merchant = payment.merchant
        self.accountName = accountName
        clientId = capture.clientId.uuidString.lowercased()
        capturedAt = CapturedAt.string(capture)
    }
}

struct PaymentNotSendable: Error {}

/// The fields of a ready record (`docs/QUICK_CAPTURE_API.md`, «Ready records», #655). A `nil` account or merchant is
/// not sent.
private struct ReadyRecordBody: Encodable {
    let amountMinor: Int
    let currency: String
    let type: String
    let categoryId: String
    let note: String
    let merchant: String?
    let accountId: String?
    let clientId: String
    let capturedAt: String
    let date: String?

    init(_ capture: Capture, _ record: ReadyRecord) {
        amountMinor = record.amountMinor
        currency = record.currency
        type = record.type.rawValue
        categoryId = record.categoryId
        note = record.note
        merchant = record.merchant
        accountId = record.accountId
        clientId = capture.clientId.uuidString.lowercased()
        capturedAt = CapturedAt.string(capture)
        date = record.date
    }
}

/// The moment of input with the offset the phone had then: `2026-10-29T14:32:05+05:00` (FT-175).
private enum CapturedAt {
    static func string(_ capture: Capture) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        formatter.timeZone = TimeZone(identifier: capture.timeZoneIdentifier) ?? .current
        return formatter.string(from: capture.capturedAt)
    }
}

private struct SuccessBody: Decodable {
    let success: Bool
    let data: CaptureAnswer
}

/// `data` of a successful `POST /api/quick-capture`, `/payment` or `/record` — `QuickCaptureResult` of
/// docs/api/openapi.yaml (#785); ApiExamplesTests decodes the shared examples with it.
struct CaptureAnswer: Decodable {
    struct Ack: Decodable {
        let title: String
        let summary: String
    }

    let status: CaptureStatus
    let ack: Ack
    let transactions: [CapturedRecord]
    let withoutAmount: [CapturedWithoutAmount]
    let notWritten: [CapturedNotWritten]
    let repeated: Bool
    /// A command over past records (#896): the assistant's answer instead of a record.
    let assistant: CaptureAssistant?

    private enum CodingKeys: String, CodingKey {
        case status
        case ack
        case transactions
        case withoutAmount
        case notWritten
        case repeated
        case assistant
    }

    // The status and the ack make it Kapelka's answer; what was written is read as far as this build can
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        status = try container.decode(CaptureStatus.self, forKey: .status)
        ack = try container.decode(Ack.self, forKey: .ack)
        transactions = container.lenientList(CapturedRecord.self, forKey: .transactions)
        withoutAmount = container.lenientList(CapturedWithoutAmount.self, forKey: .withoutAmount)
        notWritten = container.lenientList(CapturedNotWritten.self, forKey: .notWritten)
        repeated = (try? container.decodeIfPresent(Bool.self, forKey: .repeated)) ?? false
        assistant = try? container.decodeIfPresent(CaptureAssistant.self, forKey: .assistant)
    }

    var reply: CaptureReply {
        CaptureReply(
            status: status,
            title: ack.title,
            summary: ack.summary,
            records: transactions,
            withoutAmount: withoutAmount,
            notWritten: notWritten,
            repeated: repeated,
            assistant: assistant
        )
    }
}

