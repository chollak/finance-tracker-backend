import SwiftUI

/// «Настройка телефона» (#654): what is set once — the PC's address in the tailnet, the token, «Проверить связь», how to
/// set up what iOS lets no app set up itself, and «Журнал команд», which explains a failed automation. Pushed from the
/// settings sheet; «Сохранить» here saves the whole sheet, as on the sheet itself.
struct PhoneSetupView: View {
    @Bindable var draft: SettingsDraft
    let actions: SettingsActions

    @FocusState private var addressFocused: Bool

    var body: some View {
        Form {
            Section {
                TextField("https://пк.tailnet.ts.net", text: $draft.address)
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .focused($addressFocused)
            } header: {
                Text("Адрес сервера")
            } footer: {
                Text("Тот же адрес, что открывает Mini App, — с https://.")
            }
            .pastelCard()

            Section {
                TokenField(placeholder: draft.tokenPlaceholder, text: $draft.token, isFocused: $draft.tokenFocused)
            } header: {
                Text("Токен")
            } footer: {
                Text("Необязательно: токен владельца сервера (SHORTCUT_CAPTURE_TOKEN). Без него записи уходят со входом через Telegram. Хранится только в Keychain телефона.")
            }
            .pastelCard()

            Section {
                Button("Проверить связь", action: check)
                    .disabled(draft.checkLine.isChecking)
                if draft.checkLine.isChecking {
                    ProgressView()
                } else if let text = draft.checkLine.text {
                    Text(text)
                }
            }
            .pastelCard()

            SettingsErrorSection(error: draft.error)

            PhoneSetupGuides()

            // Why the Wallet automation fails now and then: iOS leaves no other trace (#241)
            Section {
                NavigationLink {
                    CommandJournalView(load: actions.journal)
                } label: {
                    PastelSettingsRow(
                        icon: "list.bullet.rectangle",
                        title: "Журнал команд",
                        subtitle: "Шаги и итог каждого запуска"
                    )
                }
            } footer: {
                Text("Что делали «Записать оплату», «Записать трату» и «Отправить очередь»: шаги, время, итог. "
                    + "Хранится только на телефоне, на сервер не уходит.")
            }
            .pastelCard()
        }
        .pastelSettingsList()
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(PhoneSetupLine.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Сохранить", action: actions.save)
            }
        }
    }

    private func check() {
        // The answer is under the fields: the keyboard would cover it
        addressFocused = false
        draft.tokenFocused = false
        let check = draft.checkLine.start()
        let (address, token) = (draft.address, draft.token)
        Task {
            let answer = await actions.checkConnection(address, token)
            draft.checkLine.finish(check, with: answer)
        }
    }
}

/// Why «Сохранить» refused: on both screens, since both save.
struct SettingsErrorSection: View {
    let error: String?

    var body: some View {
        if let error {
            Section {
                Label {
                    Text(error)
                        .fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Image(systemName: "exclamationmark.circle")
                        .foregroundStyle(Color.orange)
                }
            }
            .pastelCard()
        }
    }
}

/// What the settings screens do through the app (#654), so they draw without it in the screenshot tests.
struct SettingsActions {
    /// «Проверить связь» with the fields as typed (#283).
    let checkConnection: @MainActor (_ address: String, _ token: String) async -> String
    let journal: @MainActor () async -> [JournalRun]
    let save: @MainActor () -> Void
    let cancel: @MainActor () -> Void
}
