import SwiftUI

/// «Правила магазинов» (roadmap №4): «KORZINKA → Продукты»; a swipe deletes a rule. A rule is made in the record card —
/// «Всегда «…» для «…»».
struct MerchantRulesView: View {
    @State var model: MerchantRulesModel

    var body: some View {
        List {
            if let problem = model.problem {
                Text(problem)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.red)
            }
            Section {
                if model.loaded && model.rows.isEmpty {
                    Text("Правил пока нет. Откройте оплату и нажмите «Всегда «…» для «…»».")
                        .font(.subheadline)
                        .foregroundStyle(PastelColor.muted.color)
                }
                ForEach(model.rows) { row in
                    HStack(spacing: 12) {
                        Text(row.rule.merchant)
                            .font(.body.weight(.semibold))
                            .foregroundStyle(PastelColor.ink.color)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(row.category?.name ?? "категория скрыта")
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle((row.category == nil ? PastelColor.muted : PastelColor.pastelInk).color)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(
                                row.category.map { PastelColor.pastel($0.color).color } ?? PastelColor.track.color,
                                in: Capsule()
                            )
                    }
                    .frame(minHeight: 44)
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("\(row.rule.merchant) — \(row.category?.name ?? "категория скрыта")")
                    .swipeActions(edge: .trailing) {
                        Button("Удалить", role: .destructive) {
                            Task { await model.delete(row.id) }
                        }
                    }
                }
            } footer: {
                Text("Оплата Apple Pay и строка выписки из такого магазина сразу попадают в его категорию.")
            }
        }
        .scrollContentBackground(.hidden)
        .background(PastelColor.background.color.ignoresSafeArea())
        .navigationTitle("Правила магазинов")
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
        .refreshable { await model.load() }
    }
}
