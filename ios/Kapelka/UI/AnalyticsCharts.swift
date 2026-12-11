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

    /// A month of days: a label every 7th day, not under each bar.
    private var weekly: Bool { !data.byMonth && data.bars.count > 10 }

    var body: some View {
        let picked = selected.flatMap(data.bar(near:))
        VStack(alignment: .leading, spacing: 10) {
            // The title is the section's heading (#886); here one line: the average, or the finger's bar
            Text(picked.map { "\($0.label) · \($0.value)" } ?? data.average)
                .font(PastelText.caption.monospacedDigit())
                .foregroundStyle((picked == nil ? PastelColor.muted : .ink).color)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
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
                // Centred on the mark's interval: one month or one day. Every 7th day is a week's interval, and its label
                // stood in the middle of the week — the bar of the 11th over «8» (full run 2026-12-11, #927)
                AxisMarks(values: data.byMonth
                    ? .stride(by: .month)
                    : .stride(by: .day, count: weekly ? 7 : 1)) { _ in
                    AxisValueLabel(format: data.byMonth ? .dateTime.month(.narrow) : .dateTime.day(), centered: !weekly)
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
