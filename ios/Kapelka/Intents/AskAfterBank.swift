import AppIntents

/// «Спросить про перевод» (#897): for the automation «Приложение → TBC UZ → Закрыто». A transfer in a bank's app or a
/// card paid in plastic passes the Wallet automation by: right after the bank's app closes, iOS asks what it was,
/// without opening Kapelka. The answer is a phrase like one typed in the field «Записать…» — the same queue, the same
/// server, its result a notification. An empty answer, «нет», «ничего» write nothing.
struct AskAfterBankIntent: AppIntent {
    static var title: LocalizedStringResource { "Спросить про перевод" }
    static var description: IntentDescription {
        IntentDescription(
            "Для автоматизации «Приложение закрыто» (TBC, Payme…): спрашивает, был ли перевод или оплата, и записывает ответ как фразу."
        )
    }
    static var openAppWhenRun: Bool { false }

    @Parameter(
        title: "Что было",
        description: "Оставьте пустым: спросит при каждом запуске.",
        requestValueDialog: IntentDialog(stringLiteral: "Был перевод или оплата? Например: «перевод Ане 200к». Не было — «нет»")
    )
    var phrase: String

    /// No dialog and no output value, as «Записать оплату»: the result comes as a notification.
    func perform() async throws -> some IntentResult {
        let services = AppServices.shared
        let background = services.background
        let command = AskAfterBankCommand(queue: services.queue, send: { await background.run() })
        try await command.record(phrase)
        return .result()
    }
}

/// The work of «Спросить про перевод» without App Intents around it.
struct AskAfterBankCommand: Sendable {
    let queue: CaptureQueue
    /// Sends the queue within the command's time: `BackgroundSend.run()`.
    let send: @Sendable () async -> Void

    /// `true` — the answer is on the phone and on its way; `false` — there was nothing to write.
    @discardableResult
    func record(_ answer: String) async throws -> Bool {
        guard let phrase = Self.phrase(from: answer) else { return false }
        let capture = try await queue.add(phrase)
        if capture.state == .pending {
            await send()
        }
        return true
    }

    /// Answers that mean «nothing happened».
    private static let nothing: Set<String> = ["нет", "не", "ничего", "не было", "no", "-", "—"]

    /// The phrase to write, or `nil` for an empty answer or a «нет».
    static func phrase(from answer: String) -> String? {
        let text = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        let bare = text.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".!,"))
        return nothing.contains(bare) ? nil : text
    }
}
