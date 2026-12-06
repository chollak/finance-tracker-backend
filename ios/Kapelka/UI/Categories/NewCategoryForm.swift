import SwiftUI

extension EnvironmentValues {
    /// «Новая категория» (#711): set at the root; `nil` — the choice offers none.
    @Entry var addCategory: CategoryAdder? = nil
}

/// «Новая категория» (#711): the name, and «Внутри категории» — a top-level category it goes inside («Семья → Жена»),
/// or none. The name of a category the user already has chooses that one instead. «Добавить» sends at once; the screen
/// that shows it chooses what comes back. Shown inside the sheet that asks — pushed in the record card, unfolded in the
/// statement's sheet — never as a sheet over a sheet (`ios/UX.md`).
struct NewCategoryForm: View {
    let type: Record.Kind
    /// Every category of the user, for the parents and for a name already taken.
    let categories: [CopyCategory]
    let add: CategoryAdder
    let done: (CopyCategory) -> Void

    @State private var name = ""
    @State private var parentId: String?
    @State private var busy = false
    @State private var problem: String?
    @FocusState private var focused: Bool

    init(type: Record.Kind, categories: [CopyCategory], parentId: String? = nil, add: @escaping CategoryAdder,
         done: @escaping (CopyCategory) -> Void) {
        self.type = type
        self.categories = categories
        self.add = add
        self.done = done
        // Only a category it can go inside: a hidden one or «Другое» starts with none
        let start = parentId.flatMap { id in CategoryTree.parents(categories, type: type).first { $0.id == id }?.id }
        _parentId = State(initialValue: start)
    }

    private var parents: [CopyCategory] { CategoryTree.parents(categories, type: type) }
    private var cleaned: String? { NewCategory.clean(name) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField(type == .expense ? "Название, например «Жена»" : "Название, например «Аренда»", text: $name)
                .font(.body.weight(.bold))
                .foregroundStyle(PastelColor.ink.color)
                .focused($focused)
                .submitLabel(.done)
                .onSubmit(save)
                .padding(.horizontal, 16)
                .frame(minHeight: 52)
                .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .accessibilityLabel("Название новой категории")
            if !parents.isEmpty {
                Text("Внутри категории")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(PastelColor.muted.color)
                FlowChips(items: [nil] + parents.map(Optional.some), selected: parentId) { parent in
                    parentId = parent?.id
                }
            }
            if let problem {
                Text(problem)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.red)
            }
            Button(busy ? "Добавляю…" : addTitle, action: save)
                .buttonStyle(.pastelPrimary)
                .disabled(cleaned == nil || busy)
        }
        .onAppear { focused = true }
    }

    /// «Добавить» or «Добавить в «Семья»».
    private var addTitle: String {
        guard let parent = parents.first(where: { $0.id == parentId }) else { return "Добавить" }
        return "Добавить в «\(parent.name)»"
    }

    private func save() {
        guard let name = cleaned, !busy else { return }
        if let same = NewCategory.existing(named: name, type: type, in: categories) {
            // Already there: chosen, not added twice
            done(same)
            return
        }
        let parent = parents.first { $0.id == parentId }
        let category = NewCategory(
            type: type, name: name, color: NewCategory.color(parent: parent, existing: categories, type: type),
            parentId: parent?.id
        )
        busy = true
        problem = nil
        Task {
            let result = await add(category)
            busy = false
            switch result {
            case let .success(added): done(added)
            case let .failure(failure): problem = "Не добавил: \(failure.reason)"
            }
        }
    }
}

/// The parents as pills that wrap: «Нет» first.
private struct FlowChips: View {
    let items: [CopyCategory?]
    let selected: String?
    let pick: (CopyCategory?) -> Void

    var body: some View {
        WrapLayout(spacing: 8) {
            ForEach(items, id: \.?.id) { item in
                let chosen = item?.id == selected
                Button {
                    pick(item)
                } label: {
                    Text(item?.name ?? "Нет")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle((item == nil ? PastelColor.ink : PastelColor.pastelInk).color)
                        .padding(.horizontal, 16)
                        .frame(minHeight: 44)
                        .background(
                            item.map { PastelColor.pastel($0.color).color } ?? PastelColor.card.color,
                            in: Capsule()
                        )
                        .overlay {
                            if chosen { Capsule().strokeBorder(PastelColor.ink.color, lineWidth: 2) }
                        }
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(chosen ? .isSelected : [])
            }
        }
    }
}

/// Lays its views in rows, left to right, starting a new row when one is full.
struct WrapLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var (x, y, row) = (CGFloat(0), CGFloat(0), CGFloat(0))
        var widest = CGFloat(0)
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width {
                y += row + spacing
                (x, row) = (0, 0)
            }
            x += size.width + spacing
            widest = max(widest, x - spacing)
            row = max(row, size.height)
        }
        return CGSize(width: proposal.width ?? widest, height: y + row)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var (x, y, row) = (bounds.minX, bounds.minY, CGFloat(0))
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > bounds.minX, x + size.width > bounds.maxX {
                y += row + spacing
                (x, row) = (bounds.minX, 0)
            }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            row = max(row, size.height)
        }
    }
}
