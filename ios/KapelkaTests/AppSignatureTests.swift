import Foundation
import SwiftUI
import Testing
@testable import Kapelka

/// Finds the test bundle, where `Fixtures/` is copied.
private final class FixtureBundle {}

/// #450: the build signed with a free Apple ID lives 7 days. When it expires the app reads from its
/// `embedded.mobileprovision`; settings show it, and the requests with the token tell the server.
@Suite("Срок подписи сборки")
struct AppSignatureTests {
    /// `Fixtures/sample.mobileprovision`: a plist signed into CMS by `openssl cms -sign -outform DER`, as Xcode's profile
    /// is — `ExpirationDate` 2026-12-09T10:15:00Z. The signer is a throwaway certificate.
    private static func sample() throws -> Data {
        let url = try #require(Bundle(for: FixtureBundle.self).url(forResource: "sample", withExtension: "mobileprovision"))
        return try Data(contentsOf: url)
    }

    private static let tashkent: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tashkent")!
        return calendar
    }()

    private static func moment(_ text: String) -> Date {
        ISO8601DateFormatter().date(from: text)!
    }

    @Test("дата окончания — ExpirationDate из образца профиля")
    func expiryFromSample() throws {
        #expect(AppSignature.expiry(ofProfile: try Self.sample()) == Self.moment("2026-12-09T10:15:00Z"))
    }

    @Test("не профиль, обрезанный профиль, профиль без даты — нет срока")
    func noExpiry() throws {
        let sample = try Self.sample()
        #expect(AppSignature.expiry(ofProfile: Data()) == nil)
        #expect(AppSignature.expiry(ofProfile: Data("не профиль".utf8)) == nil)
        // Cut inside the plist: the certificates and the signature come after it
        let plistEnd = try #require(sample.range(of: Data("</plist>".utf8)))
        #expect(AppSignature.expiry(ofProfile: sample.prefix(upTo: plistEnd.lowerBound - 20)) == nil)
        let undated = Data("""
            <?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Name</key><string>x</string></dict></plist>
            """.utf8)
        #expect(AppSignature.expiry(ofProfile: undated) == nil)
    }

    @Test("сборка без файла профиля (симулятор, App Store) — нет срока")
    func noProfileInBundle() {
        // The tests run inside the simulator's build, which carries no profile
        #expect(AppSignature.expiry(in: .main) == nil)
        #expect(AppSignature.current == nil)
    }

    @Test("строка в настройках: дата и сколько дней осталось")
    func lineDaysLeft() {
        let expires = Self.moment("2026-12-09T10:15:00Z") // 15:15 in Tashkent
        let line = SignatureLine.of(expiresAt: expires, now: Self.moment("2026-12-06T06:00:00Z"), calendar: Self.tashkent)
        #expect(line == SignatureLine(text: "Подпись сборки — до 9\u{00A0}декабря, 3 дня", isUrgent: false))
        let week = SignatureLine.of(expiresAt: expires, now: Self.moment("2026-12-02T10:15:00Z"), calendar: Self.tashkent)
        #expect(week == SignatureLine(text: "Подпись сборки — до 9\u{00A0}декабря, 7 дней", isUrgent: false))
        let two = SignatureLine.of(expiresAt: expires, now: Self.moment("2026-12-07T04:00:00Z"), calendar: Self.tashkent)
        #expect(two == SignatureLine(text: "Подпись сборки — до 9\u{00A0}декабря, 2 дня", isUrgent: false))
    }

    @Test("меньше двух дней — акцентом и со временем")
    func lineUrgent() {
        let expires = Self.moment("2026-12-09T10:15:00Z")
        let tomorrow = SignatureLine.of(expiresAt: expires, now: Self.moment("2026-12-08T12:00:00Z"), calendar: Self.tashkent)
        #expect(tomorrow == SignatureLine(text: "Подпись сборки — до 9\u{00A0}декабря, завтра в 15:15", isUrgent: true))
        let today = SignatureLine.of(expiresAt: expires, now: Self.moment("2026-12-09T03:00:00Z"), calendar: Self.tashkent)
        #expect(today == SignatureLine(text: "Подпись сборки — до 9\u{00A0}декабря, сегодня в 15:15", isUrgent: true))
        // Two calendar days ahead, but less than 48 hours left
        let close = SignatureLine.of(expiresAt: expires, now: Self.moment("2026-12-07T18:00:00Z"), calendar: Self.tashkent)
        #expect(close?.isUrgent == true)
    }

    @Test("срок прошёл — так и сказано; без срока строки нет")
    func lineExpiredOrNone() {
        let expires = Self.moment("2026-12-09T10:15:00Z")
        let past = SignatureLine.of(expiresAt: expires, now: Self.moment("2026-12-09T11:00:00Z"), calendar: Self.tashkent)
        #expect(past == SignatureLine(text: "Подпись сборки истекла 9\u{00A0}декабря в 15:15", isUrgent: true, isExpired: true))
        #expect(SignatureLine.of(expiresAt: nil, now: expires, calendar: Self.tashkent) == nil)
    }

    /// «До срока подключите iPhone» under a signature that has already ended is wrong (#460).
    @Test("подпись под строкой: до срока — как успеть, после — что делать сейчас (#460)")
    func footer() throws {
        let expires = Self.moment("2026-12-09T10:15:00Z")
        let ahead = try #require(SignatureLine.of(expiresAt: expires, now: Self.moment("2026-12-09T03:00:00Z"), calendar: Self.tashkent))
        #expect(!ahead.isExpired)
        #expect(ahead.footer == "Сборка с бесплатным Apple ID живёт 7 дней. До срока подключите iPhone и снова нажмите Run в Xcode — "
            + "иначе приложение не откроется, а оплаты Apple Pay не запишутся.")

        let past = try #require(SignatureLine.of(expiresAt: expires, now: Self.moment("2026-12-09T10:15:00Z"), calendar: Self.tashkent))
        #expect(past.isExpired)
        #expect(past.footer == "Подпись истекла: после закрытия приложение не откроется, а оплаты Apple Pay не запишутся. "
            + "Подключите iPhone к маку и снова нажмите Run в Xcode.")
    }

    /// The row's text must not move when the line turns urgent: both signs take one width (#460).
    @Test("знак строки одной ширины — обычный и срочный (#460)", arguments: [DynamicTypeSize.large, .accessibility3])
    @MainActor
    func iconWidth(size: DynamicTypeSize) {
        func width(_ view: some View) -> CGFloat {
            UIHostingController(rootView: view.environment(\.dynamicTypeSize, size))
                .sizeThatFits(in: CGSize(width: 400, height: 400)).width
        }
        let usual = width(SignatureIcon(isUrgent: false))
        #expect(usual == width(SignatureIcon(isUrgent: true)))
        // Neither glyph is cut: the width holds the wider of the two
        #expect(usual >= width(Image(systemName: "signature")))
        #expect(usual >= width(Image(systemName: "exclamationmark.triangle.fill")))
    }

    private static let signed = ServerConfiguration(
        baseURL: TestSettings.address,
        token: TestSettings.token,
        signatureExpires: moment("2026-12-09T10:15:00Z")
    )

    @Test("запись уходит с датой в X-App-Signature-Expires, без срока — без заголовка")
    func captureHeader() throws {
        let capture = Capture(clientId: UUID(), text: "кофе 25к", capturedAt: Self.moment("2026-12-02T10:00:00Z"), timeZoneIdentifier: "Asia/Tashkent")
        let signed = try CaptureClient.request(for: capture, to: Self.signed)
        #expect(signed.value(forHTTPHeaderField: "X-App-Signature-Expires") == "2026-12-09T10:15:00Z")
        #expect(signed.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == TestSettings.token)

        let unsigned = try CaptureClient.request(for: capture, to: ServerConfiguration(baseURL: TestSettings.address, token: TestSettings.token))
        #expect(unsigned.value(forHTTPHeaderField: "X-App-Signature-Expires") == nil)
    }

    /// The server keeps the date only from a request with the token; «Записи» go with the session of the sign-in
    /// since #454, so the date goes with the queue, Apple Pay payments and the commands alone.
    @Test("запросы «Записей» — с сессией, без токена и без даты (#454)")
    func recordsHeader() async throws {
        let settings = TestSettings()
        settings.set(Self.signed)
        let transport = FakeTransport([.http(200, body: RecordsReply.accounts([]))])
        _ = try await RecordsClient(configuration: { settings.recordsAccess }, transport: transport).accounts()

        let request = try #require(await transport.requests.first)
        #expect(request.value(forHTTPHeaderField: "X-App-Signature-Expires") == nil)
        #expect(request.value(forHTTPHeaderField: "X-Shortcut-Capture-Token") == nil)
        #expect(request.value(forHTTPHeaderField: "Cookie") == "daftar_session=\(TestSettings.session)")
    }
}
