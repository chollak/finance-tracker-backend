import SwiftUI

/// The settings sheet (#654): what is used day to day on top — the build's signature, the sign-in through the bot, Wallet
/// cards → accounts — and what is set once on «Настройка телефона», one row away. Until the address and the token are
/// saved that row is first, with what is missing.
struct SettingsView: View {
    let model: AppModel

    @Environment(\.dismiss) private var dismiss
    @State private var draft: SettingsDraft
    /// «Карты → счета»: the cards as edited and the server's accounts to choose from (#415).
    @State private var cardAccounts: CardAccountsForm

    init(model: AppModel) {
        self.model = model
        _draft = State(initialValue: SettingsDraft(
            address: model.services.settings.address?.absoluteString ?? "",
            // Keychain is read in `onAppear`, once; until then the saved state the app already holds
            hasToken: model.isConfigured
        ))
        _cardAccounts = State(initialValue: CardAccountsForm(cards: model.cards) { await model.cardAccounts() })
    }

    var body: some View {
        NavigationStack {
            SettingsScreen(
                setup: PhoneSetupLine.of(address: model.services.settings.address, hasToken: draft.hasToken),
                // The day changes while the sheet is open only at midnight, so it is read as the sheet draws (#450)
                signature: SignatureLine.of(
                    expiresAt: model.services.settings.signatureExpires,
                    now: Date(),
                    calendar: .current
                ),
                account: Group {
                    AccountSection(auth: model.auth, hasCopy: model.records.hasCopy) {
                        await model.records.eraseCopy()
                    }
                    // «Категории» (#714): rename, hide, subcategories; with the sign-in, as the records
                    if model.auth.isSignedIn {
                        Section {
                            NavigationLink {
                                CategoriesView(model: CategoriesModel(
                                    read: { await model.copyCategories() },
                                    change: { await model.changeCategory($0, $1) },
                                    add: { await model.addCategory($0) }
                                ))
                            } label: {
                                PastelSettingsRow(
                                    icon: "square.grid.2x2",
                                    title: "Категории",
                                    subtitle: "Свои, подкатегории, скрытые"
                                )
                            }
                            // «Счета» (roadmap №6): add, rename, hide — with balances as Home counts them
                            NavigationLink {
                                AccountsView(model: AccountsModel(
                                    read: { await model.copyAccountRows() },
                                    add: { await model.addAccount($0) },
                                    change: { await model.changeAccount($0, $1) }
                                ))
                            } label: {
                                PastelSettingsRow(
                                    icon: "creditcard",
                                    title: "Счета",
                                    subtitle: "Новый, переименовать, скрыть"
                                )
                            }
                            // «Магазин → категория» (roadmap №4): made in the record card, deleted here
                            NavigationLink {
                                MerchantRulesView(model: MerchantRulesModel(
                                    rules: MerchantRules.live(model.services.accounts),
                                    categories: { await model.copyCategories() }
                                ))
                            } label: {
                                PastelSettingsRow(
                                    icon: "wand.and.stars",
                                    title: "Правила магазинов",
                                    subtitle: "Магазин всегда в своей категории"
                                )
                            }
                        }
                        // «Скачать все записи» (#787): the server's CSV through «Поделиться»
                        ExportSection(export: model.services.export)
                    }
                },
                cards: cardAccounts,
                draft: draft,
                actions: SettingsActions(
                    checkConnection: { await model.checkConnection(address: $0, token: $1) },
                    journal: model.journalRuns,
                    save: save,
                    cancel: { dismiss() }
                )
            )
        }
        .tint(.primary)
        // Typed or chosen and not saved: a swipe down asks before dropping it, as the record's card does (#664)
        .confirmsDiscardingChanges(draft.isChanged || cardAccounts.isChanged) { dismiss() }
        // Once per opening, from Keychain (#284)
        .onAppear { draft.hasToken = model.hasToken }
        // With the saved address and token: the fields count from «Сохранить»
        .task { await cardAccounts.load() }
    }

    private func save() {
        Task {
            do throws(SettingsError) {
                try await model.saveSettings(
                    address: draft.address,
                    token: draft.token,
                    cards: cardAccounts.rows,
                    removedCards: cardAccounts.removed
                )
                dismiss()
            } catch {
                draft.error = SettingsMessage.text(for: error)
            }
        }
    }
}

/// The sheet's first screen, without the app: the screenshot tests draw it with a stand-in account section.
struct SettingsScreen<Account: View>: View {
    let setup: PhoneSetupLine
    let signature: SignatureLine?
    let account: Account
    let cards: CardAccountsForm
    let draft: SettingsDraft
    let actions: SettingsActions

    var body: some View {
        Form {
            if setup.needsSetup {
                setupSection
            }

            SettingsErrorSection(error: draft.error)

            if let signature {
                Section {
                    SignatureRow(line: signature)
                } footer: {
                    Text(signature.footer)
                }
                .pastelCard()
            }

            account
                .pastelCard()

            CardAccountsSection(form: cards)
                .pastelCard()

            TransitFareSection()
                .pastelCard()
            // «Вход по Face ID» (#834)
            AppLockSection(lock: AppLock.shared)
                .pastelCard()

            if !setup.needsSetup {
                setupSection
            }
        }
        .pastelSettingsList()
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Настройки")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            // Nothing typed or chosen: «Готово» alone — «Отмена / Сохранить» asked what would be cancelled, and at the
            // largest type they cut the title to «Настро…» (UX audit 2026-12-06)
            if draft.isChanged || cards.isChanged {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена", action: actions.cancel)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Сохранить", action: actions.save)
                        .fontWeight(.bold)
                }
            } else {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Готово", action: actions.cancel)
                        .fontWeight(.bold)
                }
            }
        }
    }

    private var setupSection: some View {
        Section {
            NavigationLink {
                PhoneSetupView(draft: draft, actions: actions)
            } label: {
                PastelSettingsRow(
                    icon: "iphone",
                    title: PhoneSetupLine.title,
                    subtitle: setup.subtitle,
                    isWarning: setup.needsSetup
                )
            }
            .accessibilityLabel(setup.spoken)
        } footer: {
            Text(setup.needsSetup
                ? "Без адреса и токена записи ждут на телефоне и не уходят на сервер."
                : "Адрес сервера, токен, «Проверить связь», Apple Pay, кнопка действия и журнал команд.")
        }
        .pastelCard()
    }
}
