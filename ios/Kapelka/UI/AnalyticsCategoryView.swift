import SwiftUI

/// One category of the period shown (#656, board «Аналитика · категория «Кафе»»): its total, share, count and average,
/// the change, its bars, and its operations by day — a tap opens the record's card, a long press its menu, as on Home.
/// Counted again whenever the analytics change: a record deleted or moved from here leaves the list.
struct AnalyticsCategoryView: View {
    let key: String
    /// The analytics shown: a new page counts the category again.
    let state: AnalyticsModel.State
    let load: (String) async -> AnalyticsCategoryPage?
    var records: RecordsList?

    @State private var page: AnalyticsCategoryPage?
    @State private var loaded = false

    var body: some View {
        ScrollView {
            if let page {
                AnalyticsCategoryContent(page: page, records: records)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
            } else if loaded {
                HomeNote(text: "В этом периоде у категории нет операций.")
                    .padding(16)
            }
        }
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle(page?.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: state) {
            page = await load(key)
            loaded = true
        }
    }
}

/// The category as it is drawn, from its page alone: the screenshots take it without the app's services.
struct AnalyticsCategoryContent: View {
    let page: AnalyticsCategoryPage
    var records: RecordsList?

    @ScaledMetric(relativeTo: .largeTitle) private var amountSize: CGFloat = 40

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            AnalyticsCard {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 10) {
                        Text(page.letter)
                            .font(.footnote.weight(.heavy))
                            .foregroundStyle(PastelColor.pastelInk.color)
                            .frame(width: 32, height: 32)
                            .background(PastelColor.pastel(page.color).color, in: Circle())
                            .dynamicTypeSize(...DynamicTypeSize.xLarge)
                            .accessibilityHidden(true)
                        Text(page.label)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(PastelColor.muted.color)
                    }
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(page.amount)
                            .font(.system(size: amountSize, weight: .bold).monospacedDigit())
                            .lineLimit(1)
                            .minimumScaleFactor(0.5)
                        Text("сум")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(PastelColor.muted.color)
                    }
                    .foregroundStyle(PastelColor.ink.color)
                    Text(page.details)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(PastelColor.muted.color)
                    if let compare = page.compare {
                        Text(compare)
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(PastelColor.ink.color)
                    }
                }
                .accessibilityElement(children: .combine)
            }
            AnalyticsCard {
                AnalyticsBarChart(data: page.chart)
            }
            if !page.days.isEmpty {
                Text("Операции")
                    .font(.title3.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.horizontal, 4)
                    .padding(.top, 4)
            }
            LazyVStack(alignment: .leading, spacing: 12) {
                ForEach(page.days) { day in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(day.title)
                            Spacer(minLength: 8)
                            Text(day.total)
                                .monospacedDigit()
                        }
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(PastelColor.muted.color)
                        .padding(.horizontal, 4)
                        .accessibilityElement(children: .combine)
                        VStack(spacing: 0) {
                            ForEach(day.lines) { line in
                                Button {
                                    records?.openCard(for: line.id, place: .analytics)
                                } label: {
                                    RecordLineView(line: line.line)
                                        .padding(.horizontal, 8)
                                }
                                .buttonStyle(.rowPress(cornerRadius: 16))
                                .accessibilityHint("Изменить запись")
                                .contextMenu {
                                    if let records {
                                        RecordRowMenu(list: records, id: line.id, place: .analytics)
                                    }
                                }
                            }
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                    }
                }
            }
        }
    }
}
