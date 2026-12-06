import SwiftUI

/// «Сверить остаток» as a system sheet (#640, board «Сверить остаток»): the question, the balance typed large on the
/// system's keypad over Kapelka's own in pale, and before saving what Kapelka has and the adjustment that would be
/// written. «Отмена» on the left, «Сверить» on the right; with something typed a swipe down asks before closing.
/// Kapelka's balance is read again from the copy as it opens (#670).
struct BalanceCorrectionSheet: View {
    @State var correction: BalanceCorrection
    /// The adjustment went in: the sheet closes, the caller shows it.
    let saved: (BalanceAdjustment) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @FocusState private var focused: Bool
    @ScaledMetric(relativeTo: .largeTitle) private var amountSize: CGFloat = 48
    @State private var fieldWidth: CGFloat = 0

    /// Up to 72 pt with the largest type, smaller once the balance would not fit the field (#670).
    private var fontSize: CGFloat {
        let shown = correction.typed.isEmpty ? correction.placeholder : correction.typed
        return BalanceEntry.fontSize(base: min(amountSize, 72), width: fieldWidth, text: shown)
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    amount
                } header: {
                    Text("Сколько сейчас на счёте «\(correction.target.name)»?")
                        .font(.title3.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                        .textCase(nil)
                        .padding(.bottom, 4)
                        .accessibilityAddTraits(.isHeader)
                }
                Section {
                    LabeledContent("Сейчас в Kapelka") {
                        Text(correction.current)
                            .monospacedDigit()
                            .foregroundStyle(PastelColor.ink.color)
                    }
                    LabeledContent("Будет поправка") {
                        Text(correction.correction ?? "нет")
                            .fontWeight(correction.correction == nil ? .regular : .bold)
                            .monospacedDigit()
                            .foregroundStyle(correction.correction == nil ? PastelColor.muted.color : PastelColor.ink.color)
                    }
                } footer: {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(correction.note)
                        if let problem = correction.problem {
                            Text(problem)
                                .foregroundStyle(.red)
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(PastelColor.background.color.ignoresSafeArea())
            .navigationTitle("Сверить остаток")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена") { dismiss() }
                        .disabled(correction.isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if correction.isSaving {
                        ProgressView()
                            .accessibilityLabel("Сверяю")
                    } else {
                        Button("Сверить") { Task { await save() } }
                            .fontWeight(.semibold)
                            .disabled(!correction.canSave)
                    }
                }
            }
        }
        .presentationDetents(RecordCardLayout.detents(at: typeSize))
        .presentationDragIndicator(.visible)
        // Something typed: a swipe down asks «Отменить правки?», as the record's card (#664); while «Сверить» is out
        // the sheet stays — what it wrote is shown on it
        .confirmsDiscardingChanges(!correction.typed.isEmpty || correction.isSaving) {
            if !correction.isSaving { dismiss() }
        }
        .sensoryFeedback(.error, trigger: correction.problem) { _, problem in problem != nil }
        .onAppear { focused = true }
        .task { await correction.refresh() }
    }

    private var amount: some View {
        // The unit in the label above, not beside the number: a long balance and the largest type keep the whole field
        VStack(alignment: .leading, spacing: 2) {
            Text("Точный остаток, \(correction.unit)")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(PastelColor.muted.color)
                .accessibilityHidden(true)
            TextField(
                "",
                text: Binding(get: { correction.typed }, set: { correction.type($0) }),
                prompt: Text(correction.placeholder).foregroundStyle(PastelColor.muted.color)
            )
            .keyboardType(correction.target.currency == "UZS" ? .numberPad : .decimalPad)
            .focused($focused)
            .font(.system(size: fontSize, weight: .heavy).monospacedDigit())
            .foregroundStyle(PastelColor.ink.color)
            .lineLimit(1)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { fieldWidth = $0 }
            .accessibilityLabel("Точный остаток, \(correction.unit)")
            .accessibilityHint("Сейчас в Kapelka \(correction.current)")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .onTapGesture { focused = true }
    }

    private func save() async {
        await correction.save()
        if let adjustment = correction.saved {
            saved(adjustment)
            dismiss()
        }
    }
}
