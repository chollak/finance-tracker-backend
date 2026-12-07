import SwiftUI

/// «Аккаунт» in the settings (#454), as in «Ещё» of the Mini App: who is signed in through the bot and «Выйти». Signed
/// out — where to sign in, and with a copy on the phone «Стереть записи с телефона» (#508): the copy shows without a
/// session (#499), and without this only deleting the app would take it. On «вы», as the sign-in screen. Neither touches
/// the queue nor the token: phrases and Apple Pay payments go on without the sign-in. Signed in — also «Удалить мои
/// данные» (#786): everything of the person on the server, then the phone signs out (App Store Guideline 5.1.1(v)).
struct AccountSection: View {
    let auth: AuthSession
    /// A copy of the records is on the phone (`RecordsList.hasCopy`).
    let hasCopy: Bool
    /// Erases the copy and the session's operations (`RecordsList.eraseCopy`), once `EraseCopyDialog` is confirmed.
    let eraseCopy: () async -> Void

    @State private var signingOut = false
    @State private var confirmsErase = false
    @State private var erasing = false
    @State private var confirmsDelete = false
    @State private var deleting = false
    /// The server did not delete (#786): the alert says why; nothing changed on the phone.
    @State private var deleteFailure: DeleteMyDataDialog.Failure?

    /// Signed out with a copy on the phone: the settings offer to erase it.
    static func offersErase(isSignedIn: Bool, hasCopy: Bool) -> Bool {
        !isSignedIn && hasCopy
    }

    static let eraseButton = "Стереть записи с телефона"

    var body: some View {
        Section {
            if auth.isSignedIn {
                LabeledContent("Вход через Telegram", value: auth.user?.name ?? "…")
                Button("Выйти", role: .destructive) {
                    signingOut = true
                    Task {
                        await auth.signOut()
                        signingOut = false
                    }
                }
                .disabled(signingOut || deleting)
                Button(DeleteMyDataDialog.button, role: .destructive) {
                    confirmsDelete = true
                }
                .disabled(signingOut || deleting)
                // The system's dialog from the button, as «Стереть записи с телефона» (#654, `ios/UX.md`)
                .confirmationDialog(DeleteMyDataDialog.title, isPresented: $confirmsDelete, titleVisibility: .visible) {
                    Button(DeleteMyDataDialog.confirm, role: .destructive, action: deleteMyData)
                    Button(DeleteMyDataDialog.dismiss, role: .cancel) {}
                } message: {
                    Text(DeleteMyDataDialog.message)
                }
            } else {
                Text("Вы не вошли")
                    .foregroundStyle(.secondary)
                if Self.offersErase(isSignedIn: auth.isSignedIn, hasCopy: hasCopy) {
                    Button(Self.eraseButton, role: .destructive) {
                        confirmsErase = true
                    }
                    .disabled(erasing)
                    // The system's dialog from the button: not a sheet over the settings sheet (#654, `ios/UX.md`)
                    .confirmationDialog(EraseCopyDialog.title, isPresented: $confirmsErase, titleVisibility: .visible) {
                        Button(EraseCopyDialog.confirm, role: .destructive, action: erase)
                        Button(EraseCopyDialog.dismiss, role: .cancel) {}
                    } message: {
                        Text(EraseCopyDialog.message)
                    }
                }
            }
        } header: {
            Text("Аккаунт")
        } footer: {
            Text(footer)
        }
        .task(id: auth.isSignedIn) { await auth.loadUser() }
        .alert(
            deleteFailure?.title ?? DeleteMyDataDialog.failureTitle,
            isPresented: Binding(get: { deleteFailure != nil }, set: { if !$0 { deleteFailure = nil } })
        ) {
            Button("Ок", role: .cancel) {}
        } message: {
            Text(deleteFailure?.detail ?? "")
        }
    }

    /// «Удалить всё» (#786): the server deletes first; only its yes signs the phone out and erases the copy.
    private func deleteMyData() {
        confirmsDelete = false
        deleting = true
        Task {
            do throws(SignInFailure) {
                try await auth.deleteMyData()
            } catch {
                deleteFailure = DeleteMyDataDialog.failure(error)
            }
            deleting = false
        }
    }

    /// The dialog closes at once; the button stays off while the copy is erased.
    private func erase() {
        confirmsErase = false
        erasing = true
        Task {
            await eraseCopy()
            erasing = false
        }
    }

    private var footer: String {
        let queue = "Записи из очереди и оплаты Apple Pay уходят и без входа."
        if auth.isSignedIn {
            return "Выход — только на этом телефоне. Удаление — навсегда, на сервере. \(queue)"
        }
        if hasCopy {
            return "Войдите через Telegram во вкладке «Записи», чтобы правки ушли на сервер. \(queue)"
        }
        return "Войдите через Telegram во вкладке «Записи». \(queue)"
    }
}
