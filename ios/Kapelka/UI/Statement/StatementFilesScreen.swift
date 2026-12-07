import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Step 1, board «Выписка · файлы и карты»: the files chosen in «Файлы» (`UIDocumentPicker` through `fileImporter`,
/// several at once), what the server read in each, and the account of every card the files name — remembered by its
/// last four digits, so the next statement asks only about a new card.
struct StatementFilesScreen: View {
    let flow: StatementFlow
    let close: () -> Void

    @State private var picking = false
    @State private var photo: PhotosPickerItem?

    /// The xlsx of TBC and Payme; the system knows the type by its name, older ones by the extension. A bank's receipt
    /// (#629) — a PDF or a picture.
    static let types: [UTType] = [UTType("org.openxmlformats.spreadsheetml.sheet") ?? UTType(filenameExtension: "xlsx") ?? .data,
                                  .pdf, .image]

    var body: some View {
        VStack(spacing: 0) {
            StatementHeader(title: flow.isReceiptOnly ? "Чек банка" : "Сверка по выписке", subtitle: "Шаг 1 из 2 · файлы и счета",
                            back: close)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    filesSection
                    if !flow.cards.isEmpty {
                        cardsSection
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
            }
        }
        .background(PastelColor.background.color.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) {
            StatementBottom(
                note: note,
                // «Проверить 0 операций» before a file read oddly (UI/UX audit 2026-12)
                title: flow.isBusy ? "Сверяю…" : flow.reviewOperations.isEmpty
                    ? "Проверить" : "Проверить \(StatementText.operationsToDo(flow.reviewOperations.count))",
                enabled: flow.canReview
            ) {
                Task { await flow.startReview() }
            }
        }
        .fileImporter(isPresented: $picking, allowedContentTypes: Self.types, allowsMultipleSelection: true) { result in
            guard case let .success(urls) = result, !urls.isEmpty else { return }
            Task { await flow.add(urls) }
        }
        .onChange(of: photo) {
            guard let item = photo else { return }
            photo = nil
            Task {
                let data = try? await item.loadTransferable(type: Data.self)
                await flow.addPicture(data, name: "Фото чека")
            }
        }
    }

    private var note: String? {
        if let problem = flow.problem { return problem }
        if flow.files.isEmpty { return "Добавьте выписку TBC или выгрузку Payme — файл xlsx, или чек банка — PDF или фото" }
        if flow.isReading { return "Читаю файлы…" }
        if let card = flow.cardWithoutAccount { return flow.accountsNote ?? "Выберите счёт для карты ····\(card)" }
        if flow.operations.isEmpty { return "В файлах нет операций" }
        if flow.reviewOperations.isEmpty { return "Все карты — не ваши: записывать нечего" }
        return nil
    }

    // MARK: - Files

    @ViewBuilder private var filesSection: some View {
        StatementLabel(text: "Файлы")
        if !flow.files.isEmpty {
            StatementCard {
                ForEach(Array(flow.files.enumerated()), id: \.element.id) { index, file in
                    if index > 0 { StatementDivider() }
                    fileRow(file)
                }
            }
        }
        Button {
            picking = true
        } label: {
            Label("Добавить файл", systemImage: "plus")
                .labelStyle(.titleAndIcon)
        }
        .buttonStyle(.pastelSecondary)
        .disabled(flow.isBusy)
        // A receipt the bank shared as a picture and saved to «Фото» (#629)
        PhotosPicker(selection: $photo, matching: .images) {
            Label("Чек из фото", systemImage: "photo")
                .labelStyle(.titleAndIcon)
        }
        .buttonStyle(.pastelSecondary)
        .disabled(flow.isBusy)
    }

    private func fileRow(_ file: StatementFlow.File) -> some View {
        // A file's name has no spaces to break at («446613******4821_03.12.2026_uzum.pdf», #639): one line, cut in the
        // middle, so its start and its extension stay
        StatementRow(mark: .symbol(file.isReceipt ? "doc.plaintext" : "doc.text"), title: file.name, caption: Self.caption(of: file),
                     titleInOneLine: true) {
            if file.state == .reading {
                ProgressView()
            } else {
                HStack(spacing: 4) {
                    if flow.canRetry(file) {
                        Button("Повторить") {
                            Task { await flow.retry(file.id) }
                        }
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                        .frame(minHeight: 44)
                        .disabled(flow.isBusy)
                    }
                    // A receipt that did not go can be dropped too, not only sent again
                    Button {
                        flow.remove(file.id)
                    } label: {
                        Image(systemName: "xmark")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(PastelColor.ink.color)
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Убрать файл")
                    .disabled(flow.isBusy)
                }
            }
        }
    }

    /// «Выписка TBC · 18 ноя – 2 дек · 52 строки», «Payme · 3 карты · 41 строка».
    static func caption(of file: StatementFlow.File) -> String {
        switch file.state {
        case .reading:
            return "Читаю…"
        case let .failed(message):
            return message
        case let .read(parsed):
            let days = parsed.operations.map(\.day).sorted()
            let cards = Set(parsed.operations.compactMap(\.cardLast4)).count
            let middle = cards > 1 ? StatementText.cards(cards) : StatementText.span(from: days.first, to: days.last)
            var parts = [StatementText.source(parsed.source), middle, StatementText.rows(parsed.operations.count)]
            if !parsed.warnings.isEmpty {
                parts.append("не прочитал \(StatementText.rows(parsed.warnings.count))")
            }
            return parts.filter { !$0.isEmpty }.joined(separator: " · ")
        }
    }

    // MARK: - Cards

    @ViewBuilder private var cardsSection: some View {
        StatementLabel(text: "Карты → счета Kapelka")
            .padding(.top, 8)
        StatementCard {
            ForEach(Array(flow.cards.enumerated()), id: \.element.id) { index, card in
                if index > 0 { StatementDivider() }
                StatementRow(
                    mark: .symbol("creditcard"),
                    title: "····\(card.last4)",
                    caption: "\(card.sources.map(StatementText.sourceShort).joined(separator: ", ")) · "
                        + StatementText.operations(card.count),
                    // «····4821» never breaks between its digits; with large type the menu goes under the text
                    titleInOneLine: true,
                    stacksAtLargeType: true
                ) {
                    accountMenu(for: card.last4)
                }
            }
        }
        Text(cardsFooter)
            .font(.footnote.weight(.medium))
            .foregroundStyle(PastelColor.muted.color)
            .padding(.horizontal, 4)
    }

    private var cardsFooter: String {
        var text = "Счёт для карты выбирается один раз — дальше подставлю сам."
        if flow.cards.contains(where: { flow.isReceiptCard($0.last4) }) {
            text += " Карта получателя перевода чужая — «Не моя карта»: останется трата или перемещение."
        }
        let both = flow.cards.filter { $0.sources.contains("tbc") && $0.sources.contains("payme") }
        if !both.isEmpty {
            let names = both.map { "····\($0.last4)" }.joined(separator: ", ")
            text += " Payme по \(names) повторяет выписку TBC: эти строки только сверю с записанным."
        }
        return text
    }

    private func accountMenu(for card: String) -> some View {
        let chosen = flow.choices[card]
        let notMine = flow.notMine.contains(card)
        return Menu {
            if flow.book.usable.isEmpty {
                // The copy has not come yet, or no account is visible and in сум (#639): the menu says why it is empty
                Text(flow.accountsNote ?? "Нет счетов")
            }
            ForEach(flow.book.usable) { balance in
                Button {
                    flow.choose(balance.id, for: card)
                } label: {
                    if balance.id == chosen {
                        Label(balance.account.name, systemImage: "checkmark")
                    } else {
                        Text(balance.account.name)
                    }
                }
            }
            // A receipt names the other side's card too: a transfer to someone (#629)
            if flow.isReceiptCard(card) {
                Divider()
                Button {
                    flow.markNotMine(card)
                } label: {
                    if notMine {
                        Label("Не моя карта", systemImage: "checkmark")
                    } else {
                        Text("Не моя карта")
                    }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text(notMine ? "Не моя" : chosen.map { flow.book.name(of: $0) } ?? "Выбрать счёт")
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.caption.weight(.bold))
            }
            .font(.subheadline.weight(.bold))
            .foregroundStyle(PastelColor.ink.color)
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background {
                if chosen == nil && !notMine {
                    Capsule().strokeBorder(PastelColor.ink.color, style: StrokeStyle(lineWidth: 1.5, dash: [5, 4]))
                } else {
                    Capsule().fill(PastelColor.track.color)
                }
            }
        }
        .fixedSize()
        .layoutPriority(1)
        .disabled(flow.isBusy)
        .accessibilityLabel(notMine ? "Карта не ваша" : chosen.map { "Счёт карты: \(flow.book.name(of: $0))" } ?? "Выбрать счёт для карты")
    }
}
