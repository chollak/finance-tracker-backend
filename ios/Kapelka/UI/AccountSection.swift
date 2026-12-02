import SwiftUI

/// «Аккаунт» in the settings (#454), as in «Ещё» of the Mini App: who is signed in through the bot and «Выйти». Signed
/// out — where to sign in. On «вы», as the sign-in screen. «Выйти» touches neither the queue nor the token: phrases and
/// Apple Pay payments go on without the sign-in.
struct AccountSection: View {
    let auth: AuthSession

    @State private var signingOut = false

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
                .disabled(signingOut)
            } else {
                Text("Вы не вошли")
                    .foregroundStyle(.secondary)
            }
        } header: {
            Text("Аккаунт")
        } footer: {
            Text(auth.isSignedIn
                ? "Выход — только на этом телефоне. Записи из очереди и оплаты Apple Pay уходят и без входа."
                : "Войдите через Telegram во вкладке «Записи». Записи из очереди и оплаты Apple Pay уходят и без входа.")
        }
        .task(id: auth.isSignedIn) { await auth.loadUser() }
    }
}
