import SwiftUI

/// «Сверка по выписке» over the tabs (#628): the files and cards, the review, «Готово» — one step on screen at a time.
struct StatementFlowView: View {
    let flow: StatementFlow
    let accountPage: (String) -> URL?
    let close: () -> Void

    var body: some View {
        Group {
            switch flow.step {
            case .files:
                StatementFilesScreen(flow: flow, close: close)
            case .review:
                if let review = flow.review {
                    StatementReviewScreen(flow: flow, review: review, close: close)
                }
            case .done:
                if let done = flow.done {
                    StatementDoneScreen(
                        done: done,
                        subtitle: doneSubtitle,
                        firstDay: flow.review?.summary.from,
                        book: flow.book,
                        checks: flow.balanceChecks,
                        accountPage: accountPage,
                        close: close
                    )
                }
            }
        }
        .tint(.primary)
        .task { await flow.load() }
        // Nothing is written until «Записать»: closing midway loses only the choices of this screen
        .interactiveDismissDisabled(flow.isBusy)
    }

    /// «Выписка TBC и Payme · 18 ноя – 2 дек».
    private var doneSubtitle: String {
        var sources: [String] = []
        for file in flow.files {
            guard case let .read(parsed) = file.state else { continue }
            let name = StatementText.source(parsed.source)
            if !sources.contains(name) { sources.append(name) }
        }
        let span = StatementText.span(from: flow.review?.summary.from, to: flow.review?.summary.to)
        return [sources.joined(separator: " и "), span].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}
