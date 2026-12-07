import Foundation
import Testing
@testable import Kapelka

/// «Цели» (roadmap №10): saved of the target, the months left, the model and the requests.
@MainActor
@Suite("Цели накоплений")
struct GoalsTests {
    private static func goal(
        _ id: String = "g1", target: Int = 1_000_000_000, account: String? = nil, saved: Int = 0, due: String? = nil,
        currency: String = "UZS"
    ) -> SavingsGoal {
        SavingsGoal(
            id: id, name: "Отпуск", targetMinor: target, currency: currency, accountId: account, savedMinor: saved,
            dueOn: due, sortOrder: 10
        )
    }

    @Test("отложено руками: доля, остаток и сколько в месяц до даты")
    func byHand() {
        let line = GoalLine.make(
            Self.goal(saved: 250_000_000, due: "2027-06-01"), balances: [:], accountNames: [:], today: "2026-12-07"
        )
        #expect(line.amounts == "2\u{00A0}500\u{00A0}000 из 10\u{00A0}000\u{00A0}000\u{00A0}сум")
        #expect(line.fraction == 0.25)
        // 7 500 000 over December…May — 6 months
        #expect(line.caption == "Осталось 7\u{00A0}500\u{00A0}000\u{00A0}сум · по 1\u{00A0}250\u{00A0}000\u{00A0}сум в месяц до 1 июня")
        #expect(!line.isDone)
    }

    @Test("на счёте — его остаток; набралось — «Цель достигнута»; срок прошёл — так и сказано")
    func onAccount() {
        let done = GoalLine.make(
            Self.goal(account: "a1"), balances: ["a1": 1_200_000_000], accountNames: ["a1": "Копилка"], today: "2026-12-07"
        )
        #expect(done.isDone)
        #expect(done.fraction == 1)
        #expect(done.caption == "Цель достигнута")
        #expect(done.accountName == "Копилка")

        let late = GoalLine.make(Self.goal(due: "2026-11-01"), balances: [:], accountNames: [:], today: "2026-12-07")
        #expect(late.caption.hasSuffix("срок прошёл"))
        #expect(GoalLine.monthsLeft(from: "2026-12-07", to: "2026-12-31") == 1)
    }

    @Test("модель: добавление, удаление с возвратом при отказе")
    func model() async {
        final class Box: @unchecked Sendable { var goals: [SavingsGoal] = [] }
        let box = Box()
        let service = GoalsService(
            list: { .success(box.goals) },
            add: { fields in
                let goal = SavingsGoal(
                    id: "new", name: fields.name ?? "", targetMinor: fields.targetMinor ?? 0, currency: "UZS",
                    accountId: nil, savedMinor: fields.savedMinor ?? 0, dueOn: nil, sortOrder: 20
                )
                box.goals.append(goal)
                return .success(goal)
            },
            change: { _, _ in .failure(.refused) },
            delete: { _ in .later(.offline) }
        )
        let model = GoalsModel(service: service, accounts: { [] }, today: { "2026-12-07" })
        await model.load()
        #expect(model.lines.isEmpty)
        #expect(await model.add(SavingsGoalFields(name: "Ноутбук", targetMinor: 1_500_000_000)))
        #expect(model.lines.map(\.name) == ["Ноутбук"])
        #expect(!(await model.change("new", SavingsGoalFields(name: "X"))))
        #expect(model.problem != nil)
        await model.delete("new")
        #expect(model.goals.count == 1)
    }

    @Test("PATCH без счёта и без даты — null, не пропуск")
    func body() throws {
        let fields = SavingsGoalFields(accountId: .some(nil), savedMinor: 100, dueOn: .some(nil))
        let json = try #require(try JSONSerialization.jsonObject(with: fields.body) as? [String: Any])
        #expect(json["accountId"] is NSNull)
        #expect(json["dueOn"] is NSNull)
        #expect(json["savedMinor"] as? Int == 100)
        #expect(json["name"] == nil)
    }
}
