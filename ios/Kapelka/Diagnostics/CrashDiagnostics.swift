import Foundation
import MetricKit

/// What a MetricKit diagnostic says, in plain values: `MXCrashDiagnostic` and `MXHangDiagnostic` cannot be made in a
/// test, these can (#747).
struct DiagnosticFacts: Equatable, Sendable {
    enum Kind: String, Sendable {
        case crash = "Crash"
        case hang = "Hang"
    }

    let kind: Kind
    var exceptionType: Int?
    var exceptionCode: Int?
    var signal: Int?
    var terminationReason: String?
    /// How long the main thread did not answer, for a hang.
    var hangSeconds: Double?
    let appVersion: String?
    /// The call stack tree's JSON (`MXCallStackTree.jsonRepresentation()`): binary names, UUIDs and offsets only.
    var callStack: String?

    /// The report the server takes: the codes in the message, so the alerts and the tracker group one failure.
    var report: ClientErrorReport {
        ClientErrorReport(
            kind: .error,
            name: kind.rawValue,
            message: message,
            stack: callStack.map { String($0.prefix(DiagnosticFacts.maxStack)) },
            appVersion: appVersion
        )
    }

    /// The server keeps 4 000 characters of a stack; more only costs the phone's traffic.
    static let maxStack = 4000

    private var message: String {
        var parts: [String] = []
        switch kind {
        case .crash:
            if let exceptionType { parts.append("exception \(exceptionType)") }
            if let exceptionCode { parts.append("code \(exceptionCode)") }
            if let signal { parts.append("signal \(signal)") }
            if let terminationReason, !terminationReason.isEmpty { parts.append(String(terminationReason.prefix(120))) }
        case .hang:
            if let hangSeconds { parts.append(String(format: "%.1f s", hangSeconds)) }
        }
        return parts.isEmpty ? "iOS \(kind.rawValue.lowercased())" : "iOS \(kind.rawValue.lowercased()): " + parts.joined(separator: ", ")
    }
}

/// Crashes and hangs of the app, reported to the server (#747). iOS gathers them itself and hands them over on a later
/// launch, a day's worth at most; the app installs nothing in the crash path. At most `maxPerDelivery` reports a
/// delivery: a crash at every launch is one failure, not a flood.
final class CrashDiagnostics: NSObject, MXMetricManagerSubscriber, Sendable {
    static let maxPerDelivery = 5

    private let client: ClientErrorClient

    init(client: ClientErrorClient) {
        self.client = client
    }

    func start() {
        MXMetricManager.shared.add(self)
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        let facts = Array(payloads.flatMap(Self.facts(in:)).prefix(Self.maxPerDelivery))
        guard !facts.isEmpty else { return }
        let client = client
        Task.detached(priority: .utility) {
            for fact in facts {
                await client.send(fact.report)
            }
        }
    }

    static func facts(in payload: MXDiagnosticPayload) -> [DiagnosticFacts] {
        let crashes = (payload.crashDiagnostics ?? []).map { crash in
            DiagnosticFacts(
                kind: .crash,
                exceptionType: crash.exceptionType?.intValue,
                exceptionCode: crash.exceptionCode?.intValue,
                signal: crash.signal?.intValue,
                terminationReason: crash.terminationReason,
                appVersion: crash.metaData.applicationBuildVersion,
                callStack: stack(crash.callStackTree)
            )
        }
        let hangs = (payload.hangDiagnostics ?? []).map { hang in
            DiagnosticFacts(
                kind: .hang,
                hangSeconds: hang.hangDuration.converted(to: .seconds).value,
                appVersion: hang.metaData.applicationBuildVersion,
                callStack: stack(hang.callStackTree)
            )
        }
        return crashes + hangs
    }

    private static func stack(_ tree: MXCallStackTree) -> String? {
        String(data: tree.jsonRepresentation(), encoding: .utf8)
    }
}
