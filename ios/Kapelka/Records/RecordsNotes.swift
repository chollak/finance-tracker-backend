import Foundation

/// A note over «Записи» about an operation the server did not do as asked (#483, `ios-offline-sync.md`, раздел 4): a
/// conflict — «Категорию изменили в Mini App — оставил «Продукты»» — or a refusal — «Правка не сохранилась: запись уже
/// удалена». It stays until it is closed or its edit is asked for again.
struct RecordsNoteCard: Equatable, Identifiable, Sendable {
    /// The operation's id, as the queue keeps the note.
    let id: UUID
    let recordId: String
    let text: String
    /// Which record: «такси · −24 000 сум»; `nil` when the copy no longer has it.
    let subject: String?
    /// The one tap that asks for the phone's edit again over what the server kept: «Поставить «Кафе»», «Да, верно»,
    /// «Повторить правку». Only for a conflict over a record still in the history.
    let retry: String?
    /// The record is in the history: «Показать» scrolls to it.
    let canShow: Bool
}

enum RecordsNotes {
    /// Newest first.
    static func cards(_ history: CopyHistory) -> [RecordsNoteCard] {
        // Called with each read (#658): nothing over the whole history unless there is a note
        guard !history.notes.isEmpty else { return [] }
        let categories = Dictionary(history.categories.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        return history.notes.reversed().map { note in
            let record = history.all[note.recordId].map {
                Record(copy: $0, category: $0.categoryId.flatMap { categories[$0] })
            }
            let title = record.map(RecordDays.title(of:))
            // `all` is the copy as the history reads it: shown when not deleted or archived
            let isShown = history.all[note.recordId]?.isShownInHistory == true
            switch note.kind {
            case let .conflict(conflicts):
                return RecordsNoteCard(
                    id: note.id,
                    recordId: note.recordId,
                    text: conflictText(conflicts, categories: categories),
                    subject: record.map(subject),
                    retry: isShown ? retryTitle(note.action, categories: categories) : nil,
                    canShow: isShown
                )
            case let .rejected(reason):
                return RecordsNoteCard(
                    id: note.id,
                    recordId: note.recordId,
                    text: rejectedText(note.action, reason: reason, title: title),
                    subject: record.map(subject),
                    retry: nil,
                    canShow: isShown
                )
            }
        }
    }

    /// The edit to ask for again: the phone's own values, over the record as the server keeps it now.
    static func retryChanges(_ note: OperationNote) -> [EditField: EditValue]? {
        guard case .conflict = note.kind, case let .edit(edit)? = note.action, !edit.changes.isEmpty else { return nil }
        return edit.changes
    }

    /// The text of the board «Исправление и история — состояния»: what changed elsewhere and what the server kept.
    static func conflictText(_ conflicts: [EditConflict], categories: [String: CopyCategory]) -> String {
        if let category = conflicts.first(where: { $0.field == EditField.categoryId.rawValue }) {
            guard case let .string(id)? = category.value, let name = categories[id]?.name else {
                return "Категорию изменили в Mini App — оставил как там"
            }
            return "Категорию изменили в Mini App — оставил «\(name)»"
        }
        return "Запись изменили в Mini App — оставил как там"
    }

    /// «Правка не сохранилась: запись уже удалена», «Не удалил «такси»: сервер не принял запрос».
    static func rejectedText(_ action: RecordOperation.Action?, reason: String, title: String?) -> String {
        let what = title.map { "«\($0)»" } ?? "запись"
        switch action {
        case .delete: return "Не удалил \(what): \(reason)"
        case .restore: return "Не вернул \(what): \(reason)"
        case .edit, nil: return "Правка не сохранилась: \(reason)"
        }
    }

    private static func retryTitle(_ action: RecordOperation.Action?, categories: [String: CopyCategory]) -> String? {
        guard case let .edit(edit)? = action, !edit.changes.isEmpty else { return nil }
        if case let .string(id)? = edit.changes[.categoryId], let name = categories[id]?.name {
            return "Поставить «\(name)»"
        }
        if edit.changes == [.needsReview: .bool(false)] {
            return "Да, верно"
        }
        return "Повторить правку"
    }

    private static func subject(_ record: Record) -> String {
        "\(RecordDays.title(of: record)) · \(MoneyText.signed(record))"
    }
}
