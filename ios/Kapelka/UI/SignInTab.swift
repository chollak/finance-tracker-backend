import SwiftUI

/// «Записи» while the app is not signed in (#454): the sign-in screen in the tab's place, with its title and the gear —
/// the address may still be missing. A new flow each time it shows: nothing of the last sign-in carries over.
struct SignInTab: View {
    /// The tab's title: «Записи», «Главная» (#482) or «Обзор» (#814) — all need the sign-in.
    let title: String
    let openSettings: () -> Void

    @State private var flow: SignInFlow

    init(model: AppModel, title: String = "Записи", openSettings: @escaping () -> Void) {
        self.title = title
        self.openSettings = openSettings
        _flow = State(initialValue: model.makeSignInFlow())
    }

    var body: some View {
        NavigationStack {
            SignInView(flow: flow)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        SettingsButton(action: openSettings)
                    }
                }
        }
    }
}

/// The sign-in over «Записи» read from the copy (#499): the same screen in a sheet, which closes by itself once signed
/// in (`RootView`). No gear: the address is there already — the copy came from it.
struct SignInSheet: View {
    @State private var flow: SignInFlow
    @Environment(\.dismiss) private var dismiss

    init(model: AppModel) {
        _flow = State(initialValue: model.makeSignInFlow())
    }

    var body: some View {
        NavigationStack {
            SignInView(flow: flow)
                .navigationTitle("Вход")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Закрыть") { dismiss() }
                    }
                }
        }
    }
}
