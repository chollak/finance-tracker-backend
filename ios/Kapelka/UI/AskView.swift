import SwiftUI

/// «Спросить Kapelka» (roadmap №9): a question about one's own money in words, the AI's short answer from the server's
/// totals of the last six months. Pushed from «Аналитика»; the questions go with the screen.
struct AskView: View {
    @State private var model: AskModel
    @FocusState private var fieldFocused: Bool

    init(service: AskService) {
        _model = State(initialValue: AskModel(service: service))
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if model.exchanges.isEmpty {
                        intro
                    }
                    ForEach(model.exchanges) { exchange in
                        AskExchangeView(exchange: exchange)
                            .id(exchange.id)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: model.exchanges) { _, exchanges in
                guard let last = exchanges.last else { return }
                withAnimation { proxy.scrollTo(last.id, anchor: .bottom) }
            }
        }
        .safeAreaInset(edge: .bottom) { field }
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle("Спросить Kapelka")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var intro: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Спросите о своих деньгах — Kapelka ответит по записям за полгода.")
                .font(.subheadline)
                .foregroundStyle(PastelColor.muted.color)
                .fixedSize(horizontal: false, vertical: true)
            ForEach(AskModel.suggestions, id: \.self) { suggestion in
                Button(suggestion) {
                    Task { await model.ask(suggestion) }
                }
                .buttonStyle(AskSuggestionStyle())
                .disabled(model.isAsking)
            }
        }
    }

    private var field: some View {
        HStack(spacing: 8) {
            TextField("Ваш вопрос", text: $model.question, axis: .vertical)
                .lineLimit(1...4)
                .focused($fieldFocused)
                .submitLabel(.send)
                .onSubmit { send() }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .frame(minHeight: 44)
                .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            Button(action: send) {
                Group {
                    if model.isAsking {
                        ProgressView().tint(PastelColor.onPrimary.color)
                    } else {
                        Image(systemName: "arrow.up")
                            .font(.body.weight(.bold))
                    }
                }
                .foregroundStyle(PastelColor.onPrimary.color)
                .frame(width: 44, height: 44)
                .background(PastelColor.primary.color, in: Circle())
                .opacity(model.canAsk || model.isAsking ? 1 : 0.4)
            }
            .disabled(!model.canAsk)
            .accessibilityLabel(model.isAsking ? "Kapelka отвечает" : "Спросить")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(PastelColor.background.color)
    }

    private func send() {
        Task { await model.ask() }
    }
}

/// A question and its answer: the question as the user asked it, the answer in a card under it.
struct AskExchangeView: View {
    let exchange: AskModel.Exchange

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(exchange.question)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(PastelColor.ink.color)
                .fixedSize(horizontal: false, vertical: true)
            Group {
                if let answer = exchange.answer {
                    Text(answer)
                        .foregroundStyle(PastelColor.ink.color)
                        .textSelection(.enabled)
                } else if let problem = exchange.problem {
                    Text(problem)
                        .foregroundStyle(PastelColor.muted.color)
                } else {
                    HStack(spacing: 8) {
                        ProgressView()
                        Text("Считаю…")
                            .foregroundStyle(PastelColor.muted.color)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .font(.body)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        }
    }
}

/// A question to start from: a pill as wide as the screen, the text at its start.
private struct AskSuggestionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .multilineTextAlignment(.leading)
            .foregroundStyle(PastelColor.ink.color)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 4)
            .background(PastelColor.card.color, in: Capsule())
            .contentShape(Capsule())
            .opacity(configuration.isPressed ? 0.75 : 1)
    }
}
