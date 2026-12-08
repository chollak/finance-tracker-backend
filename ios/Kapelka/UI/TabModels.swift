import SwiftUI

/// The models «Главная» and «Обзор» share (#814): one summary of Home and one list of goals for both tabs, made once,
/// when a tab first asks — the root drawn again makes no new ones, and the two tabs never count the same twice.
@MainActor
final class TabModels {
    private var home: HomeModel?
    private var goals: GoalsModel?

    func home(_ model: AppModel) -> HomeModel {
        if let home { return home }
        let made = HomeModel(
            copy: model.services.copy, memory: model.services.balanceCheck, review: model.services.reviewSeen,
            reminders: SystemRegularReminders(), regularChoices: StoredRegularChoices.shared,
            statementReviewed: { [cards = model.services.statementCards] in cards.lastReview }
        )
        home = made
        return made
    }

    func goals(_ model: AppModel) -> GoalsModel {
        if let goals { return goals }
        let made = GoalsModel(service: .live(model.services.accounts)) { await model.copyAccountRows() }
        goals = made
        return made
    }
}
