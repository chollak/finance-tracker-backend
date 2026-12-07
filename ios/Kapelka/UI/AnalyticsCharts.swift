import Accessibility
import Charts
import SwiftUI

/// The bars of a period (#656, Swift Charts, `ios/UX.md` «Аналитика»): a day of a week or a month, a month of a year,
/// on the scale of its own highest bar. A finger anywhere over the chart picks the bar under it (`chartXSelection`):
/// its day and amount replace the title, the other bars dim. VoiceOver reads it as an audio graph
/// (`accessibilityChartDescriptor`).
struct AnalyticsBarChart: View {
    let data: AnalyticsChartData

    @State private var selected: Date?
    @ScaledMetric(relativeTo: .body) private var chartHeight: CGFloat = 180

    var body: some View {
        let picked = selected.flatMap(data.bar(near:))
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(picked?.label ?? data.title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                Text(picked?.value ?? data.average)
                    .font(.footnote.weight(.medium).monospacedDigit())
                    .foregroundStyle(PastelColor.muted.color)
            }
            .accessibilityElement(children: .combine)
            Chart(data.bars) { bar in
                BarMark(
                    x: .value(data.byMonth ? "Месяц" : "День", bar.date, unit: data.byMonth ? .month : .day),
                    y: .value("Сумма", Double(bar.amountMinor) / 100)
                )
                .cornerRadius(3)
                .foregroundStyle(PastelColor.ink.color.opacity(picked == nil || picked?.id == bar.id ? 1 : 0.25))
            }
            .chartYScale(domain: 0...max(1, Double(data.scaleMinor) / 100))
            .chartYAxis {
                AxisMarks(position: .trailing, values: .automatic(desiredCount: 3)) { value in
                    AxisGridLine().foregroundStyle(PastelColor.track.color)
                    AxisValueLabel {
                        if let sum = value.as(Double.self) {
                            Text(Self.compact(sum))
                        }
                    }
                }
            }
            .chartXAxis {
                // Marks on whole days, each label under its own bar: `.automatic` put «7, 14…» between bars, about three
                // days off (UX audit 2026-12-06)
                AxisMarks(values: data.byMonth
                    ? .stride(by: .month)
                    : .stride(by: .day, count: data.bars.count > 10 ? 7 : 1)) { _ in
                    AxisValueLabel(format: data.byMonth ? .dateTime.month(.narrow) : .dateTime.day(), centered: true)
                }
            }
            .chartXSelection(value: $selected)
            .environment(\.locale, Locale(identifier: "ru_RU"))
            // The bars' days are Tashkent's: binned on the phone's own zone they could slip a day
            .environment(\.calendar, HomeSummary.tashkent)
            .frame(height: chartHeight)
            .accessibilityChartDescriptor(AnalyticsChartDescriptor(data: data))
        }
        .sensoryFeedback(.selection, trigger: picked?.id)
    }

    /// The scale's labels: «1,2 млн», «500 тыс», «900».
    static func compact(_ sum: Double) -> String {
        if sum >= 1_000_000 {
            let millions = (sum / 100_000).rounded() / 10
            let text = millions == millions.rounded() ? String(Int(millions)) : String(format: "%.1f", millions)
            return text.replacingOccurrences(of: ".", with: ",") + " млн"
        }
        if sum >= 1000 { return "\(Int((sum / 1000).rounded())) тыс" }
        return String(Int(sum))
    }
}

/// The chart as VoiceOver's audio graph: the bars by their labels, the amounts in сум.
struct AnalyticsChartDescriptor: AXChartDescriptorRepresentable {
    let data: AnalyticsChartData

    func makeChartDescriptor() -> AXChartDescriptor {
        let top = max(1, Double(data.scaleMinor) / 100)
        let x = AXCategoricalDataAxisDescriptor(title: data.byMonth ? "Месяц" : "День", categoryOrder: data.bars.map(\.label))
        let y = AXNumericDataAxisDescriptor(title: "Сумма", range: 0...top, gridlinePositions: []) { value in
            MoneyText.format(minor: Int(value * 100), currency: "UZS")
        }
        let series = AXDataSeriesDescriptor(
            name: data.title, isContinuous: false,
            dataPoints: data.bars.map { AXDataPoint(x: $0.label, y: Double($0.amountMinor) / 100) }
        )
        return AXChartDescriptor(
            title: data.title, summary: data.summary, xAxis: x, yAxis: y, additionalAxes: [], series: [series]
        )
    }
}

/// The categories as a ring (#656, `SectorMark`): each its share in its Pastel colour; in the middle the category the
/// finger is on — else the largest — with its share. The list under it names every one: the colour is not the only
/// sign.
struct AnalyticsDonut: View {
    let rows: [AnalyticsPage.Row]

    @State private var angle: Int?

    var body: some View {
        let shown = rows.filter { $0.amountMinor > 0 }
        let picked = angle.flatMap { row(at: $0, in: shown) }
        let middle = picked ?? shown.first
        Chart(shown) { row in
            SectorMark(angle: .value("Сумма", row.amountMinor), innerRadius: .ratio(0.64), angularInset: 1.5)
                .cornerRadius(4)
                .foregroundStyle(PastelColor.pastel(row.color).color)
                .opacity(picked == nil || picked?.id == row.id ? 1 : 0.4)
        }
        .chartAngleSelection(value: $angle)
        .chartBackground { proxy in
            GeometryReader { geometry in
                if let middle, let plot = proxy.plotFrame {
                    let frame = geometry[plot]
                    VStack(spacing: 2) {
                        Text(middle.name)
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(PastelColor.ink.color)
                            .lineLimit(1)
                            .minimumScaleFactor(0.7)
                        Text(middle.share)
                            .font(.title3.weight(.heavy).monospacedDigit())
                            .foregroundStyle(PastelColor.ink.color)
                    }
                    // The hole does not grow with the type: the name scales down to fit in it
                    .dynamicTypeSize(...DynamicTypeSize.xLarge)
                    .frame(width: frame.width * 0.55)
                    .position(x: frame.midX, y: frame.midY)
                }
            }
        }
        .frame(height: 180)
        .sensoryFeedback(.selection, trigger: picked?.id)
        // The rows under it say the same, each with its change: the ring is not read twice
        .accessibilityHidden(true)
    }

    /// The row a selected angle falls in: the sectors follow the rows, each as wide as its amount.
    private func row(at value: Int, in rows: [AnalyticsPage.Row]) -> AnalyticsPage.Row? {
        var sum = 0
        for row in rows {
            sum += row.amountMinor
            if value <= sum { return row }
        }
        return rows.last
    }
}
