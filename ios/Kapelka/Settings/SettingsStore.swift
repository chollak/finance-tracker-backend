import Foundation

/// Where the queue sends: the address in the app's `UserDefaults` (not a secret), the token only in Keychain.
/// Both live in the app's container and Keychain, so a reinstall over the old build keeps them.
final class SettingsStore: @unchecked Sendable {
    // UserDefaults and Keychain are thread-safe; the class keeps no state of its own
    private static let addressKey = "serverAddress"

    private let defaults: UserDefaults
    private let tokens: KeychainTokenStore
    private let signature: @Sendable () -> Date?
    /// The address this build comes with (#939); a saved one wins.
    private let builtIn: URL?
    /// The session of the sign-in through Telegram (#939): without a token the queue sends with it.
    private let session: @Sendable () -> String?

    /// `KAPELKA_SERVER_HOST` of the build (`Config/Base.xcconfig`, set in `Signing.local.xcconfig`); nil when not set.
    static let builtInAddress: URL? = builtIn(Bundle.main.object(forInfoDictionaryKey: "KapelkaServerHost") as? String)

    static func builtIn(_ host: String?) -> URL? {
        guard let host, !host.hasPrefix("$(") else { return nil }
        return ServerAddress.normalized(host)
    }

    /// `signatureExpires` is read when first asked, not at launch (#659): the profile is a file of the bundle, and the
    /// first frame does not wait for it.
    init(
        defaults: UserDefaults = .standard,
        tokens: KeychainTokenStore = .app,
        signatureExpires: @autoclosure @escaping @Sendable () -> Date? = AppSignature.current,
        builtIn: URL? = SettingsStore.builtInAddress,
        session: @escaping @Sendable () -> String? = { nil }
    ) {
        self.builtIn = builtIn
        self.session = session
        self.defaults = defaults
        self.tokens = tokens
        signature = signatureExpires
    }

    /// This build's signature end, sent with the token (#450).
    var signatureExpires: Date? {
        signature()
    }

    var address: URL? {
        defaults.string(forKey: Self.addressKey).flatMap(URL.init(string:)) ?? builtIn
    }

    /// The address came with the build: nothing to type before the sign-in (#939).
    var hasBuiltInAddress: Bool {
        builtIn != nil
    }

    var hasToken: Bool {
        savedToken != nil
    }

    /// An address, and a token or the sign-in's session (#939): what the screen needs to know, without the signature
    /// `configuration()` reads.
    var isConfigured: Bool {
        address != nil && (hasToken || session() != nil)
    }

    /// For «Проверить связь» with an empty field (#283); never shown.
    var savedToken: String? {
        try? tokens.read()
    }

    /// The token's configuration — the owner's phone, as before; without a token, the session's (#939).
    func configuration() -> ServerConfiguration? {
        guard let address else { return nil }
        if let token = try? tokens.read() {
            return ServerConfiguration(baseURL: address, token: token, signatureExpires: signatureExpires)
        }
        guard let session = session() else { return nil }
        return ServerConfiguration(baseURL: address, token: nil, session: session, signatureExpires: signatureExpires)
    }

    /// Checks both fields before writing either. An empty token field keeps the saved token.
    func save(address rawAddress: String, token rawToken: String) throws(SettingsError) {
        guard let address = ServerAddress.normalized(rawAddress) else { throw .badAddress }
        let token: String?
        if rawToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            // No token at all is fine since #939: the sign-in's session sends the queue
            token = nil
        } else {
            token = try CaptureToken.validated(rawToken)
        }

        if let token {
            try tokens.save(token)
        }
        defaults.set(address.absoluteString, forKey: Self.addressKey)
    }
}
