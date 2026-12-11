import SwiftUI

/// The capture sheet (FT-178, FT-220, #655): the microphone and what it heard, a field for typing, the quick chips, the
/// card of the last phrase (FT-252) and what else in the queue needs attention. A written record goes to «Записи».
/// «Записать трату» from the Action Button opens it already listening (`RootView`). Drawn by `CaptureScreen` (#652)
/// from what this view reads off the model, so the screenshots take the screen without the app's services.
struct CaptureView: View {
    let model: AppModel
    let openSettings: () -> Void
    /// A tap on a written record of the card: «Записи», scrolled to it (FT-254).
    let open: (OpenTarget) -> Void
    /// «Закрыть», and the sheet goes down after a chip wrote its expense.
    var close: () -> Void = {}
    /// The sheet opened from the field «Записать…»: the keyboard comes up.
    var focusesField = false

    var body: some View {
        // A phrase seen settled at an earlier opening is not shown again (#884)
        let phrase = model.card.onSheet(model.lastPhrase)
        let rows = model.attentionRows(excluding: phrase?.id)
        CaptureScreen(
            voice: CaptureVoice(model.voice),
            phrase: phrase,
            rows: rows,
            listOffersSendNow: CaptureRow.listOffersSendNow(
                rows,
                cardOffers: phrase?.offersSendNow == true,
                configured: model.isConfigured,
                tokenRefused: model.queueState.tokenRefused
            ),
            actions: actions,
            close: close,
            chips: model.quickChips.chips,
            focusesField: focusesField
        ) {
            // «Удалено N · Вернуть» of the card's «Удалить» — the bar of «Записи», here too
            CaptureNoticeBar(list: model.records)
        }
        // «Изменить» of the card (#937): the record's card over «Записать», as over the tabs
        .sheet(item: model.records.cardBinding(.capture)) { RecordCardSheet(card: $0) }
        .onAppear { model.card.sheetOpened(current: model.lastPhrase) }
        .onChange(of: model.lastPhrase) { _, phrase in model.card.seen(phrase) }
    }

    private var actions: CaptureActions {
        let model = model
        return CaptureActions(
            toggleVoice: { model.voice.toggle() },
            cancelVoice: { model.voice.cancel() },
            add: { try await model.add($0) },
            sendNow: { await model.sendNow() },
            retry: { await model.retry($0) },
            remove: { await model.remove($0) },
            dismiss: { await model.dismiss($0) },
            deleteFromCard: { deletion in Task { await model.card.delete(deletion) } },
            actOnCard: { action, undoing in Task { await model.card.act(action, undoing: undoing) } },
            open: open,
            editRecord: { [open] id in
                // The record is in the copy once written; before that — «Записи», scrolled to it, as a tap on the words
                if model.records.record(id: id) != nil {
                    model.records.openCard(for: id, place: .capture)
                } else {
                    open(OpenTarget(.records, record: id))
                }
            },
            openSettings: openSettings,
            writeChip: { [close] chip in
                Task {
                    // Down only once it is on the phone: the bar «Записано» with «Отменить» shows on the tab under it
                    if await model.writeChip(chip) { close() }
                }
            }
        )
    }
}

/// What the screen's buttons do; `CaptureView` gives the model's, the screenshots do nothing.
struct CaptureActions {
    var toggleVoice: @MainActor () -> Void = {}
    var cancelVoice: @MainActor () -> Void = {}
    /// The phrase is on disk when this returns.
    var add: @MainActor (String) async throws -> Void = { _ in }
    var sendNow: @MainActor () async -> Void = {}
    /// «Отправить ещё раз» (#610): `nil` or what to tell.
    var retry: @MainActor (UUID) async -> String? = { _ in nil }
    /// A waiting record off the phone: `nil` or what to tell.
    var remove: @MainActor (UUID) async -> String? = { _ in nil }
    /// «Убрать» of what the server did not write: `nil` or what to tell.
    var dismiss: @MainActor (UUID) async -> String? = { _ in nil }
    var deleteFromCard: @MainActor (LastPhrase.Deletion) -> Void = { _ in }
    /// A button of the assistant's answer on the card (#896).
    var actOnCard: @MainActor (JSONValue, Bool) -> Void = { _, _ in }
    var open: (OpenTarget) -> Void = { _ in }
    /// «Изменить» of the card (#937): the record's card over «Записать»; `nil` — no button.
    var editRecord: ((String) -> Void)? = nil
    var openSettings: () -> Void = {}
    /// A quick chip (#655): the expense written at once.
    var writeChip: @MainActor (QuickChip) -> Void = { _ in }
}

/// `recordsNoticeBar` of «Записи» as a view: on «Записать» it sits over the field, not under it.
struct CaptureNoticeBar: View {
    let list: RecordsList

    var body: some View {
        VStack(spacing: 0) {
            if let notice = list.notice {
                RecordsNoticeView(
                    notice: notice,
                    restore: { Task { await list.restoreDeleted() } },
                    dismiss: list.dismissNotice,
                    undoWrite: { Task { await list.undoWritten() } }
                )
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .motion(.default, value: list.notice)
    }
}
