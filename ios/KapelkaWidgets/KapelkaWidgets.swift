import AppIntents
import SwiftUI
import WidgetKit

/// Kapelka outside the app (roadmap №1, 2026-12): a widget on the home and lock screens and a Control Center button,
/// both «Записать трату» — the app opens already listening, as from the Action Button. They show no balance: a widget
/// reads the app's data only through an App Group, which a free Apple ID cannot sign (ios/docs/widgets.md).
@main
struct KapelkaWidgets: WidgetBundle {
    var body: some Widget {
        RecordWidget()
        RecordControl()
    }
}

/// Where a tap goes: the app handles the link in `RootView` (`AppLink`).
enum WidgetLinks {
    /// Listening at once, as «Записать трату» of the Action Button.
    static let record = URL(string: "kapelka://record")!
    /// The capture sheet with the keyboard.
    static let write = URL(string: "kapelka://write")!
}

struct RecordEntry: TimelineEntry {
    let date: Date
}

/// Nothing changes with time: one entry, never reloaded.
struct RecordProvider: TimelineProvider {
    func placeholder(in context: Context) -> RecordEntry { RecordEntry(date: Date()) }

    func getSnapshot(in context: Context, completion: @escaping (RecordEntry) -> Void) {
        completion(RecordEntry(date: Date()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<RecordEntry>) -> Void) {
        completion(Timeline(entries: [RecordEntry(date: Date())], policy: .never))
    }
}

/// «Записать трату»: small on the home screen — a microphone and a pencil, each its own link; round and wide on the
/// lock screen — the microphone.
struct RecordWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "uz.kapelka.record", provider: RecordProvider()) { _ in
            RecordWidgetView()
        }
        .configurationDisplayName("Записать трату")
        .description("Голосом или текстом — одним касанием.")
        .supportedFamilies([.systemSmall, .accessoryCircular, .accessoryRectangular])
    }
}

struct RecordWidgetView: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "mic.fill")
                    .font(.title2.weight(.semibold))
            }
            .widgetURL(WidgetLinks.record)
            .accessibilityLabel("Записать трату голосом")
            .containerBackground(for: .widget) { Color.clear }
        case .accessoryRectangular:
            HStack(spacing: 8) {
                Image(systemName: "mic.fill")
                    .font(.title3.weight(.semibold))
                VStack(alignment: .leading, spacing: 0) {
                    Text("Kapelka")
                        .font(.headline)
                    Text("Записать трату")
                        .font(.subheadline)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .widgetURL(WidgetLinks.record)
            .containerBackground(for: .widget) { Color.clear }
        default:
            VStack(alignment: .leading, spacing: 10) {
                Text("Записать трату")
                    .font(.headline.weight(.bold))
                    .foregroundStyle(.primary)
                Spacer(minLength: 0)
                HStack(spacing: 10) {
                    Link(destination: WidgetLinks.record) {
                        circle("mic.fill", filled: true)
                    }
                    .accessibilityLabel("Голосом")
                    Link(destination: WidgetLinks.write) {
                        circle("square.and.pencil", filled: false)
                    }
                    .accessibilityLabel("Текстом")
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .containerBackground(for: .widget) { Color(.systemBackground) }
        }
    }

    private func circle(_ symbol: String, filled: Bool) -> some View {
        Image(systemName: symbol)
            .font(.title3.weight(.semibold))
            .foregroundStyle(filled ? Color(.systemBackground) : Color.primary)
            .frame(width: 52, height: 52)
            .background(filled ? Color.primary : Color(.secondarySystemFill), in: Circle())
    }
}

/// The Control Center button (and the lock screen's, and the Action Button's list): «Записать трату», listening.
struct RecordControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "uz.kapelka.record.control") {
            ControlWidgetButton(action: OpenURLIntent(WidgetLinks.record)) {
                Label("Записать трату", systemImage: "mic.fill")
            }
        }
        .displayName("Записать трату")
        .description("Открывает Kapelka и сразу слушает.")
    }
}
