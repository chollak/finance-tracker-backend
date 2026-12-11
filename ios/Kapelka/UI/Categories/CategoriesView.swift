import SwiftUI

/// «Категории» of the settings (#714): расходы / доходы, each subcategory under its parent, hidden ones in `muted`. A tap
/// opens the category — its name and «Внутри категории»; a swipe hides or shows it («Другое» stays); «Новая категория»
/// on top. The record card and the statement add one on the fly too (#711).
struct CategoriesView: View {
    @State var model: CategoriesModel

    var body: some View {
        List {
            Section {
                Picker("Тип", selection: $model.type) {
                    Text("Расходы").tag(Record.Kind.expense)
                    Text("Доходы").tag(Record.Kind.income)
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            }
            if let problem = model.problem {
                Text(problem)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.red)
            }
            Section {
                NavigationLink {
                    ScrollView {
                        NewCategoryForm(type: model.type, categories: model.all, add: model.add) { category in
                            model.took(category)
                        }
                        .padding(16)
                    }
                    .background(PastelColor.background.color.ignoresSafeArea())
                    .navigationTitle("Новая категория")
                    .navigationBarTitleDisplayMode(.inline)
                } label: {
                    Label("Новая категория", systemImage: "plus")
                        .fontWeight(.semibold)
                        .foregroundStyle(PastelColor.ink.color)
                }
            }
            Section {
                ForEach(model.rows) { row in
                    NavigationLink {
                        CategoryEditView(model: model, id: row.id)
                    } label: {
                        CategoryRowLabel(row: row, letters: CategoryMonogram.letters(row.category.name, among: model.rows.map(\.category.name)))
                    }
                    .swipeActions(edge: .trailing) {
                        if !row.category.isOther {
                            Button(row.category.isHidden ? "Показать" : "Скрыть") {
                                Task { await model.apply(row.id, CategoryChange(isHidden: !row.category.isHidden)) }
                            }
                            .tint(row.category.isHidden ? .green : .gray)
                        }
                    }
                }
            } footer: {
                Text("Скрытая категория пропадает из выбора, её записи остаются. Подкатегория считается в аналитике внутри родителя.")
            }
        }
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle("Категории")
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
        .refreshable { await model.load() }
    }
}

private struct CategoryRowLabel: View {
    let row: CategoryTree.Row
    let letters: String

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let category = row.category
        HStack(spacing: 12) {
            // At the accessibility sizes the name takes the width: beside the circle «Продукты» broke into «Продукт /
            // ы» on an SE (#957)
            if !typeSize.isAccessibilitySize {
                circle(category)
            }
            Text(category.name)
                .foregroundStyle((category.isHidden ? PastelColor.muted : PastelColor.ink).color)
            if category.isHidden {
                Text("скрыта")
                    .font(.footnote)
                    .foregroundStyle(PastelColor.muted.color)
            }
        }
        .padding(.leading, typeSize.isAccessibilitySize && row.isChild ? 24 : 0)
        .accessibilityElement(children: .combine)
        .accessibilityLabel([row.parentName, category.name, category.isHidden ? "скрыта" : nil].compactMap { $0 }.joined(separator: ", "))
    }

    private func circle(_ category: CopyCategory) -> some View {
        Circle()
            .fill(PastelColor.pastel(category.color).color)
            .frame(width: row.isChild ? 22 : 28, height: row.isChild ? 22 : 28)
            .overlay {
                Text(letters)
                    .font(.caption.weight(.heavy))
                    .minimumScaleFactor(0.6)
                    .lineLimit(1)
                    .padding(2)
                    .foregroundStyle(PastelColor.pastelInk.color)
            }
            .padding(.leading, row.isChild ? 24 : 0)
            .opacity(category.isHidden ? 0.4 : 1)
            .accessibilityHidden(true)
    }
}

/// One category: the name, and «Внутри категории» unless it is «Другое» or has subcategories of its own.
private struct CategoryEditView: View {
    let model: CategoriesModel
    let id: String

    @State private var name = ""
    @State private var parentId: String?
    @State private var busy = false
    @Environment(\.dismiss) private var dismiss

    private var category: CopyCategory? { model.category(id) }
    private var canMove: Bool { category.map { !$0.isOther && !model.hasChildren(id) } ?? false }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                TextField("Название", text: $name)
                    .font(.body.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 52)
                    .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                if canMove {
                    Text("Внутри категории")
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(PastelColor.muted.color)
                    ParentChips(items: [nil] + model.parents(for: id).map(Optional.some), selected: parentId) {
                        parentId = $0?.id
                    }
                } else if model.hasChildren(id) {
                    Text("В ней есть подкатегории — внутрь другой её не перенести.")
                        .font(.footnote)
                        .foregroundStyle(PastelColor.muted.color)
                }
                if let problem = model.problem {
                    Text(problem)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.red)
                }
                Button(busy ? "Сохраняю…" : "Сохранить", action: save)
                    .buttonStyle(.pastelPrimary)
                    .disabled(busy || NewCategory.clean(name) == nil || change.isEmpty)
            }
            .padding(16)
        }
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle(category?.name ?? "Категория")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            name = category?.name ?? ""
            parentId = category?.parentId
        }
    }

    private var change: CategoryChange {
        guard let category else { return CategoryChange() }
        var change = CategoryChange()
        if let cleaned = NewCategory.clean(name), cleaned != category.name { change.name = cleaned }
        if canMove, parentId != category.parentId { change.parent = .some(parentId) }
        return change
    }

    private func save() {
        busy = true
        Task {
            let saved = await model.apply(id, change)
            busy = false
            if saved { dismiss() }
        }
    }
}

/// The parents as pills: «Нет» first.
struct ParentChips: View {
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
                        .background(item.map { PastelColor.pastel($0.color).color } ?? PastelColor.card.color, in: Capsule())
                        .overlay {
                            if chosen { Capsule().strokeBorder(PastelColor.ink.color, lineWidth: 2) }
                        }
                }
                .buttonStyle(.pressable)
                .accessibilityAddTraits(chosen ? .isSelected : [])
            }
        }
    }
}
