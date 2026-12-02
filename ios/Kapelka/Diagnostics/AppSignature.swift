import Foundation

/// When this build's signature expires (#450). A build signed with a free Apple ID lives 7 days; then iOS does not
/// start it, and the Wallet automation fails without a word — Apple Pay payments are lost. Xcode puts the provisioning
/// profile into the app as `embedded.mobileprovision`: a plist signed into CMS, its `ExpirationDate` the end of the
/// signature. A build without the file — the simulator's, the App Store's — has no such date.
enum AppSignature {
    /// Read once per process: the file does not change while the app runs.
    static let current: Date? = expiry(in: .main)

    /// The header the requests with the token carry it in; the server keeps it for the token's owner.
    static let header = "X-App-Signature-Expires"

    static func expiry(in bundle: Bundle) -> Date? {
        guard let url = bundle.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url) else { return nil }
        return expiry(ofProfile: data)
    }

    /// The plist inside the CMS envelope is plain XML: from `<?xml` to `</plist>`. No CMS decoder on iOS is needed for
    /// it — the signature is iOS's to check, not the app's.
    static func expiry(ofProfile data: Data) -> Date? {
        guard let start = data.range(of: Data("<?xml".utf8)),
              let end = data.range(of: Data("</plist>".utf8), in: start.upperBound..<data.endIndex) else { return nil }
        let plist = data.subdata(in: start.lowerBound..<end.upperBound)
        let object = try? PropertyListSerialization.propertyList(from: plist, format: nil)
        return (object as? [String: Any])?["ExpirationDate"] as? Date
    }

    /// `2026-12-09T10:15:00Z`, as the server reads it.
    static func headerValue(_ date: Date) -> String {
        ISO8601DateFormatter().string(from: date)
    }
}
