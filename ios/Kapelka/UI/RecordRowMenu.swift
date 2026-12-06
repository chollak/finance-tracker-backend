import SwiftUI

/// A long press on a record (#653): «Изменить» opens the card, «Категория» changes it in place — one edit into the
/// queue, as the card's — «Повторить» writes it again today with «Отменить» on the bar (#663), and «Удалить» last,
/// with «Вернуть» on the bar. The same on «Записи», on Home and on any screen that shows the rows of records.
struct RecordRowMenu: View {
    let list: RecordsList
    let id: String
    /// Where the card opens: the menu of Home opens it over Home.
    var place: RecordCard.Place = .records

    var body: some View {
        Button {
            list.openCard(for: id, place: place)
        } label: {
            Label("Изменить", systemImage: "pencil")
        }
        Menu {
            let current = list.record(id: id)?.categoryId
            ForEach(list.categoryChoices(for: id)) { category in
                Button {
                    Task { await list.chooseCategory(category.id, of: id) }
                } label: {
                    if category.id == current {
                        Label(category.name, systemImage: "checkmark")
                    } else {
                        Text(category.name)
                    }
                }
            }
        } label: {
            Label("Категория", systemImage: "tag")
        }
        if list.canRepeat(id) {
            Button {
                Task { await list.repeatRecord(id) }
            } label: {
                Label("Повторить", systemImage: "plus.square.on.square")
            }
        }
        Divider()
        Button(role: .destructive) {
            Task { await list.delete(id) }
        } label: {
            Label("Удалить", systemImage: "trash")
        }
    }
}

extension RecordsList {
    /// The card of one place for `.sheet(item:)`: «Записи» and Home each show only the card opened over them, so the
    /// one card never shows twice. Swiping it down closes it.
    func cardBinding(_ place: RecordCard.Place) -> Binding<RecordCard?> {
        Binding(
            get: { self.card?.place == place ? self.card : nil },
            set: { card in
                if card == nil, let open = self.card, open.place == place {
                    self.closeCard(open.id)
                }
            }
        )
    }
}
