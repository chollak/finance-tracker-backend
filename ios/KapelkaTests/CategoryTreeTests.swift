import Foundation
import Testing
@testable import Kapelka

/// Subcategories and «Новая категория» (#711).
@Suite("Категории: подкатегории и новая категория")
struct CategoryTreeTests {
    private func category(
        _ id: String, _ name: String, parent: String? = nil, order: Int = 0, color: String = "peach",
        type: Record.Kind = .expense, hidden: Bool = false, other: Bool = false
    ) -> CopyCategory {
        CopyCategory(
            id: id, type: type, name: name, color: color, isHidden: hidden, isOther: other, sortOrder: order,
            presetKey: nil, seq: 1, parentId: parent
        )
    }

    @Test("подкатегория встаёт под родителя; без родителя в списке — остаётся наверху")
    func rows() {
        let list = [
            category("food", "Продукты", order: 10),
            category("family", "Семья", order: 20),
            category("wife", "Жена", parent: "family", order: 5),
            category("lost", "Сирота", parent: "hidden", order: 30),
            category("other", "Другое", order: 1000, other: true),
        ]
        let rows = CategoryTree.rows(list)
        #expect(rows.map(\.id) == ["food", "family", "wife", "lost", "other"])
        #expect(rows.map(\.parentName) == [nil, nil, "Семья", nil, nil])
        #expect(CategoryTree.path(of: list[2], in: list) == "Семья · Жена")
        #expect(CategoryTree.path(of: list[3], in: list) == "Сирота")
    }

    @Test("внутрь можно только видимой категории верхнего уровня того же типа, не «Другое»")
    func parents() {
        let list = [
            category("family", "Семья", order: 20),
            category("food", "Продукты", order: 10),
            category("wife", "Жена", parent: "family"),
            category("old", "Старое", hidden: true),
            category("other", "Другое", other: true),
            category("salary", "Зарплата", type: .income),
        ]
        #expect(CategoryTree.parents(list, type: .expense).map(\.id) == ["food", "family"])
    }

    @Test("цвет: у подкатегории — родителя, у новой — первый свободный")
    func color() {
        let family = category("family", "Семья", color: "rose")
        let list = [category("a", "А", color: "peach"), family, category("c", "В", color: "sky", hidden: true)]
        #expect(NewCategory.color(parent: family, existing: list, type: .expense) == "rose")
        #expect(NewCategory.color(parent: nil, existing: list, type: .expense) == "sky")
    }

    @Test("имя: пробелы схлопнуты, не длиннее 40; такое же имя (регистр, ё) — уже есть")
    func names() {
        #expect(NewCategory.clean("   ") == nil)
        #expect(NewCategory.clean("  Жена   и  дети ") == "Жена и дети")
        #expect(NewCategory.clean(String(repeating: "я", count: 50))?.count == 40)
        let list = [category("tree", "Ёлка"), category("salary", "Зарплата", type: .income)]
        #expect(NewCategory.existing(named: " елка ", type: .expense, in: list)?.id == "tree")
        #expect(NewCategory.existing(named: "зарплата", type: .expense, in: list) == nil)
    }

    @Test("parentId из синхронизации доходит до копии и обратно")
    func copyKeepsParent() throws {
        let json = #"{"id":"wife","type":"expense","name":"Жена","color":"rose","parentId":"family","seq":3}"#
        let decoded = try JSONDecoder().decode(CopyCategory.self, from: Data(json.utf8))
        #expect(decoded.parentId == "family")
        let old = #"{"id":"cafe","type":"expense","name":"Кафе","seq":3}"#
        #expect(try JSONDecoder().decode(CopyCategory.self, from: Data(old.utf8)).parentId == nil)
    }
}

@Suite("Аналитика: подкатегория считается в родителе (#711)")
struct AnalyticsSubcategoryTests {
    @Test("«Жена» входит в «Семья»: одна строка категории, записи обеих")
    func rollUp() {
        let family = CopyCategory(
            id: "family", type: .expense, name: "Семья", color: "rose", isHidden: false, isOther: false, sortOrder: 10,
            presetKey: nil, seq: 1
        )
        let wife = CopyCategory(
            id: "wife", type: .expense, name: "Жена", color: "rose", isHidden: false, isOther: false, sortOrder: 20,
            presetKey: nil, seq: 2, parentId: "family"
        )
        let records = [
            CopyFixtures.record("r1", seq: 1, categoryId: "family"),
            CopyFixtures.record("r2", seq: 2, categoryId: "wife"),
        ]
        let book = AnalyticsBook.make(records: records, categories: [family, wife], accounts: [], usdRate: nil)
        #expect(book.categories.map(\.key) == ["family"])
        #expect(Set(book.entries.map(\.category)) == [0])
        #expect(book.copyCategories["wife"]?.name == "Жена")
    }
}

@Suite("Настройки «Категории» (#714)")
@MainActor
struct CategoriesModelTests {
    private static func category(_ id: String, _ name: String, parent: String? = nil, order: Int, hidden: Bool = false,
                                 type: Record.Kind = .expense) -> CopyCategory {
        CopyCategory(id: id, type: type, name: name, color: "rose", isHidden: hidden, isOther: false, sortOrder: order,
                     presetKey: nil, seq: 5, parentId: parent)
    }

    @Test("тело PATCH: только изменённое; вынести наверх — parentId: null")
    func changeBody() throws {
        let out = CategoryChange(parent: .some(nil))
        #expect(String(decoding: out.body, as: UTF8.self) == #"{"parentId":null}"#)
        let both = CategoryChange(name: "Жена", isHidden: true, parent: .some("family"))
        #expect(String(decoding: both.body, as: UTF8.self) == #"{"isHidden":true,"name":"Жена","parentId":"family"}"#)
        #expect(CategoryChange().isEmpty)
    }

    @Test("список типа — с подкатегориями под родителем; принятая правка видна сразу, отказ — словами")
    func model() async throws {
        let stored = [
            Self.category("family", "Семья", order: 20),
            Self.category("food", "Продукты", order: 10),
            Self.category("wife", "Жена", parent: "family", order: 30),
            Self.category("salary", "Зарплата", order: 10, type: .income),
        ]
        var answers: [Result<CopyCategory, RecordsFailure>] = [
            .success(CopyCategory(id: "wife", type: .expense, name: "Супруга", color: "rose", isHidden: false,
                                  isOther: false, sortOrder: 30, presetKey: nil, seq: 0, parentId: nil)),
            .failure(.refused),
        ]
        var sent: [(String, CategoryChange)] = []
        let model = CategoriesModel(
            read: { stored },
            change: { id, change in
                sent.append((id, change))
                return answers.removeFirst()
            },
            add: { _ in .failure(.refused) }
        )
        await model.load()
        #expect(model.rows.map(\.id) == ["food", "family", "wife"])
        #expect(model.hasChildren("family"))
        #expect(model.parents(for: "wife").map(\.id) == ["food", "family"])

        #expect(await model.apply("wife", CategoryChange(name: "Супруга", parent: .some(nil))))
        #expect(sent.first?.0 == "wife")
        #expect(model.category("wife")?.name == "Супруга")
        #expect(model.rows.map(\.id) == ["food", "family", "wife"])
        #expect(model.rows.last?.isChild == false)

        // The copy has not caught up yet: the change made here stays
        await model.load()
        #expect(model.category("wife")?.name == "Супруга")

        #expect(!(await model.apply("food", CategoryChange(name: "Семья"))))
        #expect(model.problem != nil)
    }
}
