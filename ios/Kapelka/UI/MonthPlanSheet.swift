import SwiftUI

/// «План месяца» (roadmap №7): how much to spend in a month; Home then says how much is left for today. The suggestion
/// is the average month of the last three. A bottom sheet, as Pastel has every pop-up.
struct MonthPlanSheet: View {
    let currentMinor: Int?
    let suggestionMinor: Int?
    /// Saves on the server; the answer is the problem to show, `nil` when it went.
    let save: (Int?) async -> String?

    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var saving = false
    @State private var problem: String?
    @FocusState private var focused: Bool

    private var minor: Int? {
        let digits = text.filter(\.isNumber)
        guard let whole = Int(digits), whole > 0, whole <= 10_000_000_000 else { return nil }
        return whole * 100
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 8) {
                        TextField("8 000 000", text: $text)
                            .keyboardType(.numberPad)
                            .font(.title2.weight(.bold).monospacedDigit())
                            .focused($focused)
                        Text("сум")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(PastelColor.muted.color)
                    }
                    .frame(minHeight: 44)
                } header: {
                    Text("Сколько тратить в месяц")
                } footer: {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Kapelka вычтет потраченное и регулярные платежи до конца месяца и разделит остаток на оставшиеся дни.")
                        if let suggestionMinor, currentMinor == nil {
                            Button("В среднем вы тратите \(MoneyText.format(minor: suggestionMinor, currency: "UZS")) — взять") {
                                text = MoneyText.bare(minor: suggestionMinor, currency: "UZS")
                            }
                            .font(.footnote.weight(.bold))
                        }
                    }
                }
                if let problem {
                    Section {
                        Text(problem)
                            .foregroundStyle(Color.orange)
                    }
                }
                if currentMinor != nil {
                    Section {
                        Button("Убрать план", role: .destructive) { send(nil) }
                            .disabled(saving)
                    }
                }
            }
            .navigationTitle("План месяца")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Сохраняю…" : "Сохранить") { send(minor) }
                        .fontWeight(.bold)
                        .disabled(minor == nil || saving)
                }
            }
            .onAppear {
                if let currentMinor {
                    text = MoneyText.bare(minor: currentMinor, currency: "UZS")
                }
                focused = true
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func send(_ value: Int?) {
        saving = true
        problem = nil
        Task {
            let failure = await save(value)
            saving = false
            if let failure {
                problem = failure
            } else {
                dismiss()
            }
        }
    }
}
