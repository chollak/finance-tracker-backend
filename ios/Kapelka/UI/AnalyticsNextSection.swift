import SwiftUI

/// What «Дальше» of «Обзор» shows besides its links (#814, #815): the recap, the forecast and the goals, moved there
/// from Home.
struct AnalyticsNext {
    /// «Итоги ноября» (roadmap №5): the first days of a month only — Home's summary counts it.
    var recap: MonthRecap?
    /// «К 31 декабря останется ≈ …» (roadmap №8) — Home's summary counts it.
    var forecast: MonthForecast?
    /// «Цели» (roadmap №10); none in the screenshots.
    var goals: GoalsModel?
}

/// «Дальше» under the chart (#814): the recap of the month before in its first days, the forecast of the month's
/// balance, the goals, and the lines «Регулярные платежи»
/// and «Спросить Kapelka» — once words in the bar on top. Nothing to show — no section.
struct AnalyticsNextSection: View {
    let next: AnalyticsNext
    let actions: AnalyticsActions
    var records: RecordsList?

    @State private var showsGoals = false
    /// «Спросить Kapelka» in a sheet over the tabs (#930): pushed into the tab, its field stood over «Записать…» of the
    /// tab bar — two fields one over the other.
    @State private var showsAsk = false

    var body: some View {
        if hasContent {
            TabSection {
                SectionHeader("Дальше")
            } content: {
                if let recap = next.recap {
                    HomeRecapCard(recap: recap)
                }
                if let forecast = next.forecast {
                    HomeForecastCard(forecast: forecast)
                }
                if let goals = shownGoals {
                    HomeGoalsCard(lines: goals.lines) { showsGoals = true }
                }
                if actions.regular != nil || actions.ask != nil {
                    links
                }
            }
            .navigationDestination(isPresented: $showsGoals) {
                if let goals = next.goals {
                    GoalsScreen(model: goals)
                }
            }
        }
    }

    private var hasContent: Bool {
        next.recap != nil || next.forecast != nil || shownGoals != nil || actions.regular != nil || actions.ask != nil
    }

    /// The goals once read; a failure with none to show hides the card, as on Home.
    private var shownGoals: GoalsModel? {
        guard let goals = next.goals, goals.loaded, goals.problem == nil || !goals.goals.isEmpty else { return nil }
        return goals
    }

    private var links: some View {
        VStack(spacing: 0) {
            if let regular = actions.regular {
                NavigationLink {
                    RegularPaymentsView(load: regular, records: records, choices: StoredRegularChoices.shared)
                } label: {
                    AnalyticsNextLine(symbol: "repeat", title: "Регулярные платежи", detail: "Что списывается каждый месяц")
                }
                .buttonStyle(.rowPress)
            }
            if actions.regular != nil, actions.ask != nil {
                Divider().padding(.leading, 68)
            }
            if let ask = actions.ask {
                Button { showsAsk = true } label: {
                    AnalyticsNextLine(
                        symbol: "questionmark.bubble", title: "Спросить Kapelka", detail: "Ответ по вашим записям"
                    )
                }
                .buttonStyle(.rowPress)
                .sheet(isPresented: $showsAsk) {
                    NavigationStack {
                        AskView(service: ask)
                            .toolbar {
                                ToolbarItem(placement: .topBarLeading) {
                                    Button { showsAsk = false } label: {
                                        Image(systemName: "xmark")
                                            .font(.body.weight(.bold))
                                            .foregroundStyle(PastelColor.ink.color)
                                    }
                                    .accessibilityLabel("Закрыть")
                                }
                            }
                    }
                    .presentationDragIndicator(.visible)
                }
            }
        }
        .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        // A pressed row lights up to the card's corners, not past them (#824)
        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
}

/// A line of «Дальше»: a 40 pt circle with the icon, the name and what it is for, the chevron.
struct AnalyticsNextLine: View {
    let symbol: String
    let title: String
    let detail: String

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .foregroundStyle(PastelColor.ink.color)
                .frame(width: 40, height: 40)
                .background(PastelColor.track.color, in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.body.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                Text(detail)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.bold))
                .foregroundStyle(PastelColor.muted.color)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(minHeight: 64)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// The balance at the month's end (roadmap №8): one line and how it is counted.
struct HomeForecastCard: View {
    let forecast: MonthForecast

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "chart.line.downtrend.xyaxis")
                .font(.body.weight(.semibold))
                .foregroundStyle(PastelColor.ink.color)
                .frame(width: 40, height: 40)
                .background(PastelColor.track.color, in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(forecast.title)
                    .font(.body.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .monospacedDigit()
                Text(forecast.detail)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// «Итоги ноября» (roadmap №5, in «Обзор» since #815): the month before in three lines — spent, against the one
/// before, the top categories.
struct HomeRecapCard: View {
    let recap: MonthRecap

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(recap.title)
                .font(.headline.weight(.bold))
                .foregroundStyle(PastelColor.pastelInk.color)
                .accessibilityAddTraits(.isHeader)
            Text(recap.spent)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(PastelColor.pastelInk.color)
            ForEach(recap.top, id: \.self) { line in
                Text(line)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(PastelColor.pastelInk.color)
                    .monospacedDigit()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(PastelColor.pastel("sky").color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
}
