import SwiftUI

/// «Цели» on Home (roadmap №10): each goal's bar and what it takes; without goals — one line to set the first.
struct HomeGoalsCard: View {
    let lines: [GoalLine]
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("Цели")
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(PastelColor.muted.color)
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(PastelColor.muted.color)
                        .accessibilityHidden(true)
                }
                if lines.isEmpty {
                    Text("Накопить на отпуск или ноутбук — поставьте цель")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(PastelColor.ink.color)
                } else {
                    ForEach(lines.prefix(3)) { line in
                        GoalLineView(line: line)
                    }
                    if lines.count > 3 {
                        Text("и ещё \(lines.count - 3)")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(PastelColor.muted.color)
                    }
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        }
        .buttonStyle(.pressable)
        .accessibilityHint("Открыть цели")
    }
}

/// A goal: the name and «2 500 000 из 10 000 000 сум», the bar, what it takes.
struct GoalLineView: View {
    let line: GoalLine

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    name
                    Spacer(minLength: 8)
                    amounts
                }
                VStack(alignment: .leading, spacing: 2) {
                    name
                    amounts
                }
            }
            ProgressView(value: line.fraction)
                .tint(line.isDone ? PastelColor.income.color : PastelColor.primary.color)
                .accessibilityHidden(true)
            Text([line.caption, line.accountName.map { "на «\($0)»" }].compactMap { $0 }.joined(separator: " · "))
                .font(.footnote.weight(.medium))
                .foregroundStyle(PastelColor.muted.color)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(line.name): \(line.amounts), \(Int((line.fraction * 100).rounded())) процентов. \(line.caption)")
    }

    private var name: some View {
        Text(line.name)
            .font(.body.weight(.bold))
            .foregroundStyle(PastelColor.ink.color)
    }

    private var amounts: some View {
        Text(line.amounts)
            .font(.subheadline.weight(.semibold).monospacedDigit())
            .foregroundStyle(PastelColor.ink.color)
    }
}

/// «Цели»: every goal; a tap changes it, a swipe deletes it; «Новая цель» on top.
struct GoalsScreen: View {
    let model: GoalsModel

    var body: some View {
        List {
            if let problem = model.problem {
                Text(problem)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.red)
            }
            Section {
                NavigationLink {
                    GoalForm(model: model, goal: nil)
                } label: {
                    Label("Новая цель", systemImage: "plus")
                        .fontWeight(.semibold)
                        .foregroundStyle(PastelColor.ink.color)
                }
                .frame(minHeight: 44)
            }
            Section {
                ForEach(model.lines) { line in
                    NavigationLink {
                        GoalForm(model: model, goal: model.goal(line.id))
                    } label: {
                        GoalLineView(line: line)
                            .padding(.vertical, 4)
                    }
                    .swipeActions(edge: .trailing) {
                        Button("Удалить", role: .destructive) {
                            Task { await model.delete(line.id) }
                        }
                    }
                }
            } footer: {
                Text("Цель на отдельном счёте считает его остаток. Без счёта — отмечайте, сколько отложили.")
            }
        }
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle("Цели")
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
        .refreshable { await model.load() }
    }
}

/// A new goal or a goal changed: the name, how much, by when, where it is saved.
private struct GoalForm: View {
    let model: GoalsModel
    let goal: SavingsGoal?

    @State private var name = ""
    @State private var target = ""
    @State private var currency = "UZS"
    @State private var hasDue = false
    @State private var due = Date().addingTimeInterval(180 * 24 * 3600)
    /// `nil` — saved by hand.
    @State private var accountId: String?
    @State private var saved = ""
    @State private var busy = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Form {
            Section {
                TextField("Название, например «Отпуск»", text: $name)
                    .font(.body.weight(.bold))
                    .onChange(of: name) { _, typed in
                        if typed.count > 40 { name = String(typed.prefix(40)) }
                    }
                HStack(spacing: 8) {
                    TextField("10 000 000", text: $target)
                        .keyboardType(.numberPad)
                        .font(.body.weight(.bold).monospacedDigit())
                    Text(unit)
                        .foregroundStyle(PastelColor.muted.color)
                }
                .frame(minHeight: 44)
            } header: {
                Text("Сколько накопить")
            }
            Section {
                Toggle("К дате", isOn: $hasDue)
                    .frame(minHeight: 44)
                if hasDue {
                    DatePicker("Дата", selection: $due, in: Date()..., displayedComponents: .date)
                        .environment(\.locale, Locale(identifier: "ru_RU"))
                }
            } footer: {
                Text("С датой Kapelka скажет, сколько откладывать в месяц.")
            }
            Section {
                Picker("Где копится", selection: $accountId) {
                    Text("Отмечаю сам").tag(String?.none)
                    ForEach(model.accounts.filter { !$0.isHidden || $0.id == accountId }) { account in
                        Text(account.name).tag(Optional(account.id))
                    }
                }
                .frame(minHeight: 44)
                if accountId == nil {
                    Picker("Валюта", selection: $currency) {
                        Text("Сумы").tag("UZS")
                        Text("Доллары").tag("USD")
                    }
                    .pickerStyle(.segmented)
                    HStack(spacing: 8) {
                        Text("Уже отложено")
                        TextField("0", text: $saved)
                            .keyboardType(.numberPad)
                            .multilineTextAlignment(.trailing)
                            .font(.body.weight(.semibold).monospacedDigit())
                        Text(unit)
                            .foregroundStyle(PastelColor.muted.color)
                    }
                    .frame(minHeight: 44)
                }
            } footer: {
                Text(accountId == nil
                    ? "Меняйте «Уже отложено», когда откладываете."
                    : "Накоплено — остаток этого счёта, как на главной.")
            }
            if let problem = model.problem {
                Section {
                    Text(problem)
                        .foregroundStyle(.red)
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle(goal == nil ? "Новая цель" : "Цель")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(busy ? "Сохраняю…" : "Сохранить", action: save)
                    .fontWeight(.bold)
                    .disabled(busy || fields == nil)
            }
        }
        .onAppear(perform: fill)
    }

    private var unit: String {
        let chosen = accountId.flatMap { id in model.accounts.first { $0.id == id }?.currency } ?? currency
        return MoneyText.unit(chosen)
    }

    private static func minor(_ text: String) -> Int? {
        let digits = text.filter(\.isNumber)
        guard !digits.isEmpty, digits.count <= 12, let whole = Int(digits) else { return nil }
        return whole * 100
    }

    private static func day(_ date: Date) -> String {
        let parts = HomeSummary.tashkent.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// What to send; `nil` — not ready (no name, no target).
    private var fields: SavingsGoalFields? {
        let cleaned = name.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !cleaned.isEmpty, let targetMinor = Self.minor(target), targetMinor > 0 else { return nil }
        let dueOn: String? = hasDue ? Self.day(due) : nil
        let savedMinor = accountId == nil ? (Self.minor(saved) ?? 0) : nil
        guard let goal else {
            return SavingsGoalFields(
                name: cleaned, targetMinor: targetMinor, currency: accountId == nil ? currency : nil,
                accountId: accountId.map { .some($0) }, savedMinor: savedMinor, dueOn: dueOn.map { .some($0) }
            )
        }
        var change = SavingsGoalFields()
        if cleaned != goal.name { change.name = cleaned }
        if targetMinor != goal.targetMinor { change.targetMinor = targetMinor }
        if accountId != goal.accountId { change.accountId = .some(accountId) }
        if accountId == nil, currency != goal.currency { change.currency = currency }
        if let savedMinor, savedMinor != goal.savedMinor || goal.accountId != nil { change.savedMinor = savedMinor }
        if dueOn != goal.dueOn { change.dueOn = .some(dueOn) }
        return change
    }

    private func fill() {
        guard let goal else { return }
        name = goal.name
        // Whole units, as typed: the cents of dollars are not typed here
        target = String(goal.targetMinor / 100)
        currency = goal.currency
        accountId = goal.accountId
        saved = goal.accountId == nil && goal.savedMinor > 0 ? String(goal.savedMinor / 100) : ""
        if let dueOn = goal.dueOn, let date = Self.date(dueOn) {
            hasDue = true
            due = date
        }
    }

    private static func date(_ day: String) -> Date? {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return HomeSummary.tashkent.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12))
    }

    private func save() {
        guard let fields else { return }
        busy = true
        Task {
            let done: Bool
            if let goal {
                done = await model.change(goal.id, fields)
            } else {
                done = await model.add(fields)
            }
            busy = false
            if done { dismiss() }
        }
    }
}
