import SwiftUI
import UIKit

/// «Скачать все записи» in the settings (#787), as in «Ещё» of the Mini App: the server's CSV of every record, handed to
/// the system's «Поделиться» — Files, Mail, Telegram. With the sign-in only, as the records. Without a connection —
/// why, in an alert; nothing breaks.
struct ExportSection: View {
    let export: RecordsExportClient?

    @State private var downloading = false
    @State private var failure: ExportFailure?

    static let title = "Скачать все записи"
    static let subtitle = "Файл CSV — сохранить или отправить"
    static let failureTitle = "Не получилось скачать"

    var body: some View {
        Section {
            Button(action: download) {
                HStack {
                    PastelSettingsRow(icon: "square.and.arrow.up", title: Self.title, subtitle: Self.subtitle)
                    if downloading {
                        Spacer()
                        ProgressView()
                    }
                }
            }
            .disabled(downloading || export == nil)
            .accessibilityHint("Откроет «Поделиться» с файлом CSV")
        }
        .alert(
            Self.failureTitle,
            isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
        ) {
            Button("Ок", role: .cancel) {}
        } message: {
            Text(failure?.message ?? "")
        }
    }

    private func download() {
        guard let export else { return }
        downloading = true
        Task {
            do throws(ExportFailure) {
                let file = try await export.download()
                SystemShare.present(file)
            } catch {
                failure = error
            }
            downloading = false
        }
    }
}

/// The system's «Поделиться» over whatever is on screen — the settings sheet among them: `ShareLink` needs the file
/// before the tap, and this one is the server's, read after it.
@MainActor
enum SystemShare {
    static func present(_ file: URL) {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard
            let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first,
            var top = scene.keyWindow?.rootViewController
        else { return }
        while let next = top.presentedViewController, !next.isBeingDismissed {
            top = next
        }
        let controller = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        controller.popoverPresentationController?.sourceView = top.view
        top.present(controller, animated: true)
    }
}
