import SwiftUI

/// The sign-in screen (#454) after the browser's (FT-128, `LoginView.tsx`; boards «Вход по прямой ссылке», «Вход · ждём
/// подтверждения», «Вход не подтвердили»): the same three states and words — on «вы», as the bot and the Mini App
/// (the rest of the app moves to «вы» in #312) — in the app's standard components: the logo, a sign, the title, the
/// text and the buttons at the bottom.
struct SignInView: View {
    let flow: SignInFlow

    @Environment(\.scenePhase) private var scenePhase

    private static let steps = [
        "Откроется чат с ботом Kapelka",
        "Нажмите там «Запустить» и «Подтвердить»",
        "Вернитесь сюда — вход завершится сам",
    ]

    /// The name, the sign and the title stop growing here (#488): at the largest sizes the long title alone took the
    /// first screen, under the button, and the text began below it. The text and the buttons keep the chosen size.
    static let largestHeading = DynamicTypeSize.accessibility1

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Text("Kapelka")
                    .font(.title3.bold())
                    .dynamicTypeSize(...Self.largestHeading)
                    .accessibilityAddTraits(.isHeader)
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
        }
        .safeAreaInset(edge: .bottom) { buttons }
        .task { await flow.appeared() }
        // While waiting: a question every 3 seconds, and at once on the return from Telegram
        .task(id: flow.screen) { await flow.keepAsking() }
        .onChange(of: scenePhase) {
            guard scenePhase == .active else { return }
            Task { await flow.check() }
        }
    }

    @ViewBuilder private var content: some View {
        switch flow.screen {
        case .checking, .signingIn:
            ProgressView()
                .frame(maxWidth: .infinity)
                .padding(.top, 40)
                .accessibilityLabel(flow.screen == .signingIn ? "Вход подтверждён. Открываю Kapelka" : "Проверяю вход")
        case .start:
            header(
                // Not the door with an arrow: it read as «Выйти» (UI/UX audit 2026-12)
                symbol: "person.crop.circle.badge.plus",
                title: "Траты и доходы — голосом, текстом и фото чека",
                text: "Kapelka живёт в Telegram. Войдите тем же аккаунтом — в приложении будут те же счета и записи, "
                    + "что в боте."
            )
            VStack(alignment: .leading, spacing: 10) {
                ForEach(Array(Self.steps.enumerated()), id: \.offset) { index, step in
                    Label(step, systemImage: "\(index + 1).circle")
                }
            }
            Text("Пароль не нужен. Kapelka видит только ваше имя в Telegram — не чаты и не контакты.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        case let .waiting(login):
            header(
                symbol: "ellipsis.bubble",
                title: "Подтвердите вход в Telegram",
                text: "В чате с ботом Kapelka нажмите «Подтвердить» — вход здесь завершится сам.",
                pulses: true
            )
            Text("Чат не открылся или кнопки нет? Нажмите «Открыть Telegram», а в чате — «Запустить».")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 2) {
                Text("Ссылка для входа действует")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Text(SignInNotice.expiryLine(login.expiresAt, calendar: .current))
                    .font(.body.weight(.semibold))
            }
            .accessibilityElement(children: .combine)
        case .expired:
            header(
                symbol: "clock",
                title: "Вход не подтвердили",
                text: "Ссылка для входа действует 5 минут, и это время вышло. Нажмите ниже — откроется чат с ботом "
                    + "Kapelka, там нажмите «Подтвердить»."
            )
        }
        if let notice = flow.notice {
            VStack(alignment: .leading, spacing: 2) {
                Text(notice.title).font(.subheadline.weight(.semibold))
                Text(notice.detail).font(.subheadline).foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
        }
    }

    private func header(symbol: String, title: String, text: String, pulses: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Image(systemName: symbol)
                .font(.largeTitle)
                .dynamicTypeSize(...Self.largestHeading)
                .symbolEffect(.pulse, isActive: pulses)
                .accessibilityHidden(true)
            Text(title)
                .font(.title2.bold())
                .dynamicTypeSize(...Self.largestHeading)
                .accessibilityAddTraits(.isHeader)
            Text(text)
                .foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private var buttons: some View {
        VStack(spacing: 12) {
            switch flow.screen {
            case .start, .expired:
                Button {
                    Task { await flow.start() }
                } label: {
                    Text("Войти через Telegram")
                }
                // Pastel's main button: `.borderedProminent` under the app's tint was white on white in the dark theme
                .buttonStyle(.pastelPrimary)
                .disabled(flow.busy)
            case .waiting:
                Button {
                    Task { await flow.openTelegram() }
                } label: {
                    Text("Открыть Telegram")
                }
                .buttonStyle(.pastelPrimary)
                Button("Отменить вход") {
                    Task { await flow.cancel() }
                }
            case .checking, .signingIn:
                EmptyView()
            }
        }
        .padding()
        .background(.bar)
    }
}
