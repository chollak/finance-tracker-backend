import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Kapelka

/// Where the screenshots go; without it they are not taken.
private let screenshotsFolder = ProcessInfo.processInfo.environment["KAPELKA_SCREENSHOTS"].map { URL(fileURLWithPath: $0) }

/// Mockups of the new «Записать» (#908), two directions to choose from, with the keyboard up: A — a screen of its own
/// with the answers over the field, as in a chat; B — no screen, a panel over «Главная». Static pictures for the choice,
/// removed once one is built.
@MainActor
@Suite("Макеты нового «Записать» (#908)", .enabled(if: screenshotsFolder != nil))
struct CaptureMockupScreenshotTests {
    private static let now = Date(timeIntervalSince1970: 1_792_479_600)

    private static let chips: [QuickChip] = {
        func category(_ id: String, _ name: String, _ color: String) -> CopyCategory {
            CopyCategory(id: id, type: .expense, name: name, color: color, isHidden: false, isOther: false, sortOrder: 0,
                         presetKey: nil, seq: 1)
        }
        func often(_ category: String, _ note: String, _ amount: Int, _ count: Int) -> FrequentRecord {
            FrequentRecord(categoryId: category, note: note, amountMinor: amount, currency: "UZS", accountId: "card", count: count)
        }
        return QuickChips.make(
            frequent: [often("cafe", "Обед", 4_500_000, 9), often("taxi", "Такси", 1_800_000, 7),
                       often("cafe", "Кофе", 2_500_000, 6), often("food", "Продукты", 15_000_000, 4)],
            categories: [category("cafe", "Кафе", "rose"), category("taxi", "Транспорт", "sky"), category("food", "Продукты", "peach")],
            accounts: [],
            defaultAccountId: nil
        )
    }()

    private static func homeSummary() -> HomeSummary {
        func account(_ id: String, _ name: String, opening: Int, order: Int) -> CopyAccount {
            CopyAccount(id: id, name: name, kind: id == "cash" ? "cash" : "card", currency: "UZS",
                        openingBalanceMinor: opening, openingDate: "2026-10-01", openingAt: nil, isHidden: false,
                        sortOrder: order, seq: 1)
        }
        func category(_ id: String, _ name: String, _ color: String, type: Record.Kind = .expense) -> CopyCategory {
            CopyCategory(id: id, type: type, name: name, color: color, isHidden: false, isOther: false, sortOrder: 0,
                         presetKey: nil, seq: 1)
        }
        func record(_ id: String, _ amount: Int, _ category: String, note: String, date: String,
                    type: Record.Kind = .expense) -> CopyRecord {
            CopyRecord(id: id, amountMinor: amount, type: type, semanticType: type.rawValue, needsReview: false,
                       description: note, date: date, merchant: nil, categoryId: category, accountId: "card",
                       currency: "UZS", source: "telegram", clientId: nil, isArchived: false,
                       createdAt: "\(date)T09:00:00.000Z", updatedAt: nil, deletedAt: nil, seq: 1)
        }
        var input = HomeInput()
        input.accounts = [account("card", "Карта", opening: 0, order: 0), account("cash", "Наличные", opening: 240_000_000, order: 1)]
        input.settings = .object(["defaultAccountId": .string("card")])
        input.categories = [category("food", "Продукты", "peach"), category("taxi", "Транспорт", "sky"),
                            category("cafe", "Кафе", "rose"), category("salary", "Зарплата", "mint", type: .income)]
        input.records = [
            record("r1", 18_640_000, "food", note: "Супермаркет", date: "2026-10-20"),
            record("r2", 2_400_000, "taxi", note: "Такси", date: "2026-10-20"),
            record("r3", 2_500_000, "cafe", note: "Кофе с собой", date: "2026-10-19"),
            record("r4", 1_629_500_000, "salary", note: "Аванс", date: "2026-10-10", type: .income),
        ]
        return HomeSummary.make(input, now: now)
    }

    @Test("A — свой экран, ответы над полем; B — панель над главной; с клавиатурой, светлая и тёмная")
    func mockups() async throws {
        let folder = try #require(screenshotsFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let summary = Self.homeSummary()
        let shots: [(String, AnyView)] = [
            ("MockupA", AnyView(MockupA(chips: Self.chips, written: true))),
            ("MockupAEmpty", AnyView(MockupA(chips: Self.chips, written: false))),
            ("MockupB", AnyView(MockupB(chips: Self.chips, summary: summary, written: true))),
            ("MockupBEmpty", AnyView(MockupB(chips: Self.chips, summary: summary, written: false))),
        ]
        for (name, view) in shots {
            for style in [UIUserInterfaceStyle.light, .dark] {
                let theme = style == .dark ? "Dark" : ""
                try await render(view, style: style, to: folder.appending(path: "\(name)\(theme).png"))
            }
        }
    }

    private func render(_ content: some View, style: UIUserInterfaceStyle, to file: URL) async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.overrideUserInterfaceStyle = style
        window.rootViewController = UIHostingController(rootView: content.tint(.primary))
        window.isHidden = false
        try await Task.sleep(for: .milliseconds(800))
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        try #require(image.pngData()).write(to: file)
    }
}

// MARK: - The parts both directions share

/// The answer to the phrase, compact: the sign (the check draws itself in), «Записал 2 траты», «Отменить», the records
/// as short lines with their sums.
private struct MockResult: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("«хлеб 12к, бензин 300к»")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(PastelColor.muted.color)
            HStack(spacing: 12) {
                Image(systemName: "checkmark")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(PastelColor.onPrimary.color)
                    .frame(width: 32, height: 32)
                    .background(PastelColor.primary.color, in: Circle())
                Text("Записал 2 траты")
                    .font(.headline.weight(.heavy))
                    .foregroundStyle(PastelColor.ink.color)
                Spacer(minLength: 8)
                Text("Отменить")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .padding(.horizontal, 14)
                    .frame(minHeight: 36)
                    .background(PastelColor.track.color, in: Capsule())
            }
            VStack(spacing: 0) {
                MockLine(title: "Хлеб", detail: "Продукты · Карта", amount: "−5 000")
                MockLine(title: "Бензин", detail: "Транспорт · Карта", amount: "−200 000")
            }
        }
    }
}

private struct MockLine: View {
    let title: String
    let detail: String
    let amount: String

    var body: some View {
        HStack(spacing: 8) {
            Text(title).font(.subheadline.weight(.bold)).foregroundStyle(PastelColor.ink.color)
            Text(detail).font(.subheadline.weight(.medium)).foregroundStyle(PastelColor.muted.color)
            Spacer(minLength: 8)
            Text(amount).font(.subheadline.weight(.bold).monospacedDigit()).foregroundStyle(PastelColor.ink.color)
            Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(PastelColor.muted.color)
        }
        .frame(minHeight: 40)
    }
}

/// The field and the microphone as `CaptureComposer` draws them, still: the caret in an empty field.
private struct MockComposer: View {
    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 2) {
                Rectangle().fill(Color.accentColor).frame(width: 2, height: 22)
                Text("Кофе 25к, такси 18к…")
                    .font(.body.weight(.medium))
                    .foregroundStyle(PastelColor.muted.color)
                Spacer(minLength: 8)
                Image(systemName: "arrow.up")
                    .font(.body.weight(.bold))
                    .foregroundStyle(PastelColor.segOff.color)
                    .frame(width: 40, height: 40)
                    .background(PastelColor.track.color, in: Circle())
            }
            .padding(.leading, 20)
            .padding(.trailing, 8)
            .frame(height: 56)
            .background(PastelColor.card.color, in: Capsule())
            Image(systemName: "mic.fill")
                .font(.title2.weight(.semibold))
                .foregroundStyle(PastelColor.onPrimary.color)
                .frame(width: 56, height: 56)
                .background(PastelColor.primary.color, in: Circle())
        }
        .padding(.horizontal, 16)
    }
}

/// The system keyboard's place and look: the picture of where the thumb is, not the keyboard itself.
private struct MockKeyboard: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let dark = scheme == .dark
        let base = dark ? Color(white: 0.17) : Color(red: 0.82, green: 0.83, blue: 0.85)
        let key = dark ? Color(white: 0.42) : .white
        VStack(spacing: 11) {
            HStack(spacing: 24) {
                ForEach(["кофе", "кафе", "купил"], id: \.self) {
                    Text($0).font(.body).foregroundStyle(dark ? Color.white : .black).frame(maxWidth: .infinity)
                }
            }
            .frame(height: 34)
            ForEach([12, 11, 9], id: \.self) { count in
                HStack(spacing: 5) {
                    ForEach(0..<count, id: \.self) { _ in
                        RoundedRectangle(cornerRadius: 5).fill(key).frame(height: 42)
                    }
                }
                .padding(.horizontal, count == 9 ? 46 : 3)
            }
            HStack(spacing: 5) {
                RoundedRectangle(cornerRadius: 5).fill(key.opacity(0.6)).frame(width: 90, height: 42)
                RoundedRectangle(cornerRadius: 5).fill(key).frame(height: 42)
                RoundedRectangle(cornerRadius: 5).fill(Color.accentColor).frame(width: 90, height: 42)
                    .overlay(Text("Отпр.").font(.callout.weight(.semibold)).foregroundStyle(.white))
            }
            .padding(.horizontal, 3)
        }
        .padding(.top, 6)
        .padding(.bottom, 40)
        .frame(maxWidth: .infinity)
        .background(base)
    }
}

// MARK: - A: a screen of its own, the answers over the field

/// A full screen with no sheet and no large title: a slim top (cross, «Записать», gear), the answers stacked from the
/// field upwards as in a chat — the newest right over the chips, the earlier ones above it, faded; what waits for the
/// network is one line. Everything sits where the keyboard leaves room: nothing to scroll for the last answer.
private struct MockupA: View {
    let chips: [QuickChip]
    let written: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Image(systemName: "xmark")
                    .font(.body.weight(.bold))
                    .foregroundStyle(PastelColor.ink.color)
                    .frame(width: 44, height: 44)
                    .background(PastelColor.card.color, in: Circle())
                Spacer()
                Text("Записать").font(.headline.weight(.heavy)).foregroundStyle(PastelColor.ink.color)
                Spacer()
                Image(systemName: "gearshape")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(PastelColor.ink.color)
                    .frame(width: 44, height: 44)
                    .background(PastelColor.card.color, in: Circle())
            }
            .padding(.horizontal, 16)
            .padding(.top, 54)
            Spacer(minLength: 0)
            if written {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 8) {
                        Image(systemName: "checkmark").font(.caption.weight(.bold))
                        Text("Кофе · Кафе").font(.footnote.weight(.bold))
                        Spacer()
                        Text("−25 000").font(.footnote.weight(.bold).monospacedDigit())
                    }
                    .foregroundStyle(PastelColor.muted.color)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 40)
                    .background(PastelColor.card.color.opacity(0.6), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                    MockResult()
                        .padding(16)
                        .background(PastelColor.card.color, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                    HStack(spacing: 8) {
                        Image(systemName: "wifi.slash").font(.footnote.weight(.bold))
                        Text("1 фраза ждёт связи").font(.footnote.weight(.semibold))
                        Spacer()
                        Text("Отправить").font(.footnote.weight(.bold))
                    }
                    .foregroundStyle(PastelColor.muted.color)
                    .padding(.horizontal, 4)
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
            } else {
                VStack(spacing: 6) {
                    Text("Напишите или скажите")
                        .font(.title3.weight(.bold))
                        .foregroundStyle(PastelColor.ink.color)
                    Text("«кофе 25 тысяч, такси 18к наличными»")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(PastelColor.muted.color)
                }
                .frame(maxWidth: .infinity)
                .padding(.bottom, 24)
            }
            QuickChipsRow(chips: chips, write: { _ in })
                .padding(.bottom, 8)
            MockComposer()
                .padding(.bottom, 8)
            MockKeyboard()
        }
        .background(PastelColor.background.color)
        .ignoresSafeArea()
    }
}

// MARK: - B: no screen, a panel over «Главная»

/// No screen at all: the field at the bottom of «Главная» rises with the keyboard; over it a panel with the answer to the
/// last phrase and the chips. «Главная» stays in sight above it, dimmed; a tap there or a swipe down closes the panel.
/// What waits and what needs a tap is on «Главная»'s card «Нужно внимание».
private struct MockupB: View {
    let chips: [QuickChip]
    let summary: HomeSummary
    let written: Bool

    var body: some View {
        ZStack(alignment: .bottom) {
            HomeScreen(state: .ready(summary), refresh: {}, openSettings: {}, openRecords: {}, openCapture: {})
            Color.black.opacity(0.28).ignoresSafeArea()
            VStack(spacing: 0) {
                Capsule().fill(PastelColor.track.color).frame(width: 36, height: 5).padding(.top, 8)
                if written {
                    MockResult()
                        .padding(.horizontal, 20)
                        .padding(.top, 12)
                        .padding(.bottom, 14)
                } else {
                    Text("Напишите или скажите: «кофе 25 тысяч»")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(PastelColor.muted.color)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 20)
                        .padding(.vertical, 14)
                }
                QuickChipsRow(chips: chips, write: { _ in })
                    .padding(.bottom, 8)
                MockComposer()
                    .padding(.bottom, 8)
                MockKeyboard()
            }
            .background(
                PastelColor.background.color,
                in: UnevenRoundedRectangle(topLeadingRadius: 28, topTrailingRadius: 28, style: .continuous)
            )
        }
        .ignoresSafeArea()
    }
}
