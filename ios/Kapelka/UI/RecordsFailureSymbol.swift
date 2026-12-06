import Foundation

extension RecordsFailure {
    /// The symbol next to the reason in «Записи» and the sheet of categories (#282): the one the card on «Записать»
    /// draws for the same reason (`LastPhraseView`), so «wifi.slash» means no network on both tabs.
    var systemImage: String {
        switch self {
        case .notConfigured: "gearshape"
        case .signedOut: "person.crop.circle.badge.exclamationmark"
        case .later(.offline): "wifi.slash"
        case .later(.noAnswer), .later(.serverError): "clock"
        case .later(.busy): "hourglass"
        case .refused: "xmark.circle"
        case .recordGone: "trash"
        case .categoryGone: "questionmark.circle"
        case .copyUnavailable: "lock"
        case .noCopy: "arrow.down.circle"
        }
    }
}
