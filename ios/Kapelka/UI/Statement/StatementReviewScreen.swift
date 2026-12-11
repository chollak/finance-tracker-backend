import SwiftUI

/// Step 2, boards «Выписка · проверка» and «… конец списка»: «Новые» with the category guessed (a tap changes it),
/// «Нужен ответ» (a tap asks), «Переводы между счетами», and folded «Уже есть» and «Пропущено». The numbers of the
/// headings are the server's `summary`, taken as they are.
struct StatementReviewScreen: View {
    let flow: StatementFlow
    let review: StatementReview
    let close: () -> Void

    /// «Новые» shows three rows until «Ещё N».
    static let shownNew = 3

    @State private var allNew = false
    @State private var openAlready = false
    @State private var openSkipped = false
    @State private var question: StatementQuestion?

    var body: some View {
        VStack(spacing: 0) {
            StatementHeader(title: flow.isReceiptOnly ? "Проверьте чек" : "Проверьте выписку", subtitle: subtitle, back: flow.back)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if !flow.activePayments.isEmpty { paymentsSection }
                    if !visibleNew.isEmpty { newSection }
                    if !visibleAsk.isEmpty { askSection }
                    if !review.transfer.isEmpty { transferSection }
                    if !review.already.isEmpty || !review.skip.isEmpty { leftOutSection }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
            }
        }
        .background(PastelColor.background.color.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) { bottom }
        .sheet(item: $question) { question in
            StatementQuestionSheet(question: question, book: flow.book, note: flow.decisions.notes[question.id] ?? "",
                                   done: { answer in
                apply(answer, to: question)
                self.question = nil
            }, clear: {
                flow.clear(question.id)
                self.question = nil
            }, close: { self.question = nil }, noted: { flow.setNote($0, for: question.id) },
               added: { flow.remember($0) })
        }
    }

    private var subtitle: String {
        let parts = ["Шаг 2 из 2", StatementText.operations(review.summary.operations),
                     StatementText.span(from: review.summary.from, to: review.summary.to)]
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// Rows a payment of the queue stands for are in «Оплата Apple Pay», not here (#629).
    private var visibleNew: [StatementReview.New] {
        review.new.filter { !flow.covered.contains($0.operation.externalId) }
    }

    private var visibleAsk: [StatementReview.Ask] {
        review.ask.filter { !flow.covered.contains($0.operation.externalId) }
    }

    @ViewBuilder private var bottom: some View {
        let count = flow.actionCount
        let note = flow.problem ?? (flow.unanswered > 0 ? "\(flow.unanswered) без ответа пока не запишу"
            : count == 0 ? "Записывать нечего: всё уже есть в Kapelka или пропущено" : nil)
        if count == 0 {
            StatementBottom(note: note, title: "Закрыть", enabled: !flow.isBusy) {
                flow.sendMatchedOnClose()
                close()
            }
        } else {
            StatementBottom(
                note: note,
                title: flow.isBusy ? "Записываю…" : "Записать \(StatementText.operationsToDo(count))",
                enabled: !flow.isBusy
            ) {
                Task { await flow.commit() }
            }
        }
    }

    private func apply(_ answer: StatementAnswer, to question: StatementQuestion) {
        if question.reason == nil, case let .record(_, categoryId, _) = answer {
            flow.setCategory(categoryId, for: question.id)
        } else {
            flow.answer(answer, for: question.id)
        }
    }

    // MARK: - New

    @ViewBuilder private var newSection: some View {
        let group = review.summary.new
        StatementGroupHeading(
            title: "Новые",
            caption: [StatementText.operations(group.count), StatementText.sums(debit: group.debitMinor, credit: group.creditMinor),
                      "категория угадана"].compactMap { $0 }.joined(separator: " · ")
        )
        let shown = allNew ? visibleNew : Array(visibleNew.prefix(Self.shownNew))
        StatementCard {
            ForEach(Array(shown.enumerated()), id: \.element.operation.id) { index, item in
                if index > 0 { StatementDivider() }
                newRow(item)
            }
            if !allNew, visibleNew.count > Self.shownNew {
                StatementDivider()
                Button {
                    allNew = true
                } label: {
                    HStack(spacing: 6) {
                        Text("Ещё \(visibleNew.count - Self.shownNew)")
                        Image(systemName: "chevron.down").font(.caption.weight(.bold))
                    }
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .frame(maxWidth: .infinity, minHeight: 48)
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func newRow(_ item: StatementReview.New) -> some View {
        let chosen = flow.decisions.categories[item.operation.externalId]
        let skipped = flow.decisions.answers[item.operation.externalId] == .skip
        let own = flow.book.category(chosen)
        let name = own?.name ?? item.category.name
        let sure = chosen != nil || item.category.sure
        let color = own?.color ?? item.category.color
        // A guess keeps its category's colour, the «?» stays in the caption (#938): the dashed «?» is only for a row of
        // «Нужен ответ» that waits — a list of guesses all in «?» read as if nothing was known
        let mark: StatementMark = skipped ? .symbol("minus") : .letter(StatementText.letter(name), color: color)
        let said = skipped ? "Не запишу" : "\(name)\(sure ? "" : "?") · \(flow.book.name(of: item.accountId))"
        return Button {
            question = .new(item, categoryId: chosen, skipped: skipped)
        } label: {
            StatementRow(
                mark: mark,
                title: StatementText.title(of: item.operation),
                caption: "\(said) · \(StatementText.day(item.operation.day))\(noteCaption(item.operation.externalId))"
            ) {
                StatementAmount(text: StatementText.signed(item.operation), isIncome: item.operation.isCredit)
            }
        }
        .buttonStyle(.plain)
        .accessibilityHint("Сменить категорию")
    }

    // MARK: - Apple Pay payments of a receipt (#629)

    @ViewBuilder private var paymentsSection: some View {
        StatementGroupHeading(title: "Оплата Apple Pay", caption: "уже на телефоне — второй записи не будет")
        StatementCard {
            ForEach(Array(flow.activePayments.enumerated()), id: \.element.externalId) { index, item in
                if index > 0 { StatementDivider() }
                paymentRow(externalId: item.externalId, payment: item.payment)
            }
        }
    }

    private func paymentRow(externalId: String, payment: ReceiptPayment) -> some View {
        let operation = flow.operation(externalId)
        let merchant = payment.capture.payment?.merchant ?? "Оплата Apple Pay"
        let time = payment.capture.capturedAt.formatted(date: .omitted, time: .shortened)
        let caption = switch payment {
        case .zeroAmount: "\(time) · Wallet передал 0 — допишу сумму чека"
        case .waiting: "\(time) · ждёт отправки — запишется сама"
        }
        return StatementRow(mark: .symbol("creditcard"), title: merchant, caption: caption) {
            VStack(alignment: .trailing, spacing: 2) {
                if let operation {
                    StatementAmount(text: StatementText.signed(operation), isIncome: false)
                }
                Button("Другая") {
                    flow.notThisPayment(externalId)
                }
                .font(.footnote.weight(.bold))
                .foregroundStyle(PastelColor.muted.color)
                .frame(minHeight: 44)
                .accessibilityLabel("Это другая оплата")
            }
        }
    }

    // MARK: - Questions

    @ViewBuilder private var askSection: some View {
        let group = review.summary.ask
        StatementGroupHeading(
            title: "Нужен ответ",
            caption: [StatementText.operations(group.count), StatementText.sums(debit: group.debitMinor, credit: group.creditMinor)]
                .compactMap { $0 }.joined(separator: " · ")
        )
        .padding(.top, 8)
        StatementCard {
            ForEach(Array(visibleAsk.enumerated()), id: \.element.operation.id) { index, item in
                if index > 0 { StatementDivider() }
                askRow(item)
            }
        }
    }

    private func askRow(_ item: StatementReview.Ask) -> some View {
        let operation = item.operation
        let answer = flow.decisions.answers[operation.externalId]
        let (mark, said) = answered(answer, operation: operation)
        return Button {
            question = .ask(item, answer: answer)
        } label: {
            StatementRow(
                mark: mark,
                title: StatementText.title(of: operation),
                caption: "\(said ?? StatementText.question(item.reason, credit: operation.isCredit)) · \(StatementText.day(operation.day))\(answer == .skip ? "" : noteCaption(operation.externalId))"
            ) {
                StatementAmount(text: StatementText.signed(operation), isIncome: operation.isCredit)
            }
        }
        .buttonStyle(.plain)
        .accessibilityHint(answer == nil ? "Ответить" : "Изменить ответ")
    }

    /// « · «с коллегами»» after the caption of a row with a comment (#712).
    private func noteCaption(_ externalId: String) -> String {
        flow.decisions.note(externalId).map { " · «\($0)»" } ?? ""
    }

    /// The circle and the words of an answer given; the dashed «?» before it.
    private func answered(_ answer: StatementAnswer?, operation: StatementOperation) -> (StatementMark, String?) {
        switch answer {
        case let .record(type, categoryId, _)?:
            let category = flow.book.category(categoryId)
            let name = category?.name ?? "Категория"
            return (.letter(StatementText.letter(name), color: category?.color ?? "mist"),
                    "\(type == .income ? "Доход" : "Трата") · \(name)")
        case let .move(other)?:
            let account = flow.book.name(of: other)
            return (.symbol("arrow.left.arrow.right"), operation.isCredit ? "Перемещение с \(account)" : "Перемещение на \(account)")
        case .skip?:
            return (.symbol("minus"), "Не запишу")
        case nil:
            return (.question, nil)
        }
    }

    // MARK: - Moves

    @ViewBuilder private var transferSection: some View {
        let group = review.summary.transfer
        StatementGroupHeading(
            title: "Переводы между счетами",
            caption: [StatementText.moves(group.count), StatementText.amount(group.debitMinor, sign: .auto) + "\u{00A0}сум",
                      "не расходы"].joined(separator: " · ")
        )
        .padding(.top, 8)
        StatementCard {
            ForEach(Array(review.transfer.enumerated()), id: \.offset) { index, item in
                if index > 0 { StatementDivider() }
                StatementRow(
                    mark: .symbol("arrow.left.arrow.right"),
                    title: "\(flow.book.name(of: item.fromAccountId)) → \(flow.book.name(of: item.toAccountId))",
                    caption: "\(StatementText.moment(item.occurredAt)) · \(StatementText.transferReason(item))"
                ) {
                    StatementAmount(text: StatementText.amount(item.amountMinor, sign: .auto))
                }
            }
        }
    }

    // MARK: - Left out

    @ViewBuilder private var leftOutSection: some View {
        StatementLabel(text: "Не войдёт в запись")
            .padding(.top, 8)
        StatementCard {
            if !review.already.isEmpty {
                foldRow(title: "Уже есть", caption: alreadyCaption, count: review.summary.already.count, open: $openAlready)
                if openAlready {
                    ForEach(Array(review.already.enumerated()), id: \.offset) { _, item in
                        StatementDivider()
                        StatementRow(
                            mark: .symbol("checkmark"),
                            title: StatementText.title(of: item.operation),
                            caption: "\(StatementText.found(item)) · \(StatementText.day(item.operation.day))"
                        ) {
                            StatementAmount(text: StatementText.signed(item.operation), isIncome: item.operation.isCredit)
                        }
                    }
                }
            }
            if !review.already.isEmpty, !review.skip.isEmpty { StatementDivider() }
            if !review.skip.isEmpty {
                foldRow(title: "Пропущено", caption: "Ещё не проведены банком или отменены",
                        count: review.summary.skip.count, open: $openSkipped)
                if openSkipped {
                    ForEach(Array(review.skip.enumerated()), id: \.offset) { _, item in
                        StatementDivider()
                        StatementRow(
                            mark: .symbol("minus"),
                            title: StatementText.title(of: item.operation),
                            caption: "\(StatementText.skipped(item)) · \(StatementText.day(item.operation.day))"
                        ) {
                            StatementAmount(text: StatementText.signed(item.operation), isIncome: item.operation.isCredit)
                        }
                    }
                }
            }
        }
    }

    /// «Записаны раньше: Apple Pay, бот, вручную · −6 412 000 сум».
    private var alreadyCaption: String {
        let group = review.summary.already
        let sources = group.sources.map(StatementText.recordSource).reduce(into: [String]()) { names, name in
            if !names.contains(name) { names.append(name) }
        }
        let first = sources.isEmpty ? "Записаны раньше" : "Записаны раньше: \(sources.joined(separator: ", "))"
        return [first, StatementText.sums(debit: group.debitMinor, credit: group.creditMinor)].compactMap { $0 }
            .joined(separator: " · ")
    }

    private func foldRow(title: String, caption: String, count: Int, open: Binding<Bool>) -> some View {
        Button {
            open.wrappedValue.toggle()
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.body.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                    Text(caption)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(PastelColor.muted.color)
                }
                Spacer(minLength: 8)
                Text("\(count)")
                    .font(.body.weight(.heavy).monospacedDigit())
                    .foregroundStyle(PastelColor.ink.color)
                Image(systemName: open.wrappedValue ? "chevron.up" : "chevron.down")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(PastelColor.muted.color)
            }
            .padding(.vertical, 12)
            .frame(minHeight: 60)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(open.wrappedValue ? "Открыто" : "Свёрнуто")
    }
}
