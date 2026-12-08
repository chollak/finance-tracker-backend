# Module System

`createModules()` (`src/appModules.ts`) возвращает **15 модулей приложения**, каждый с чётко определённой ответственностью. `CategoryModule` добавлен в FT-099, `AccountModule` — в FT-101, `FxModule` — в FT-102, `BotMessageModule` — в FT-122, `NotificationModule` — в FT-124, `ExportModule` — в FT-126, `AuthModule` — в FT-128, `AuditModule` — в FT-131, `SyncModule` — в #480, `StatementImportModule` — в #624, `QuickCaptureModule` — обёртка над текстовым разбором для `POST /api/quick-capture`. `OpenAIUsageModule` удалён в FT-174: его админские маршруты с января отвечали `401`, и их никто не вызывал. `BudgetModule` удалён в #264, `DebtModule` — в #265 (решение 2026-11-04) — ниже, «Бюджеты — удалены» и «Долги — удалены».

Backend-дашборда больше нет (#205): `GET /api/dashboard/*` вместе с `DashboardService`, `DashboardController`, `AlertService` и платными insights удалён — его никто не вызывал. Главная читает свои маршруты (FT-111), аналитика — `/api/analytics` (FT-120).

## Кратко: все модули

> Перенесено из `CLAUDE.md` 2026-12-06, чтобы корневые инструкции агента грузились короче. Текст — как был там.


`createModules()` in `src/appModules.ts` returns **15 app modules** (OpenAIUsageModule was removed in FT-174: its admin routes never worked and nothing called them; BudgetModule in #264; DebtModule in #265 — see «No debts» below):

1. **TransactionModule** - CRUD operations for transactions + analytics; gets its categories through the `CategoryResolver` port
2. **VoiceProcessingModule** - AI-powered voice/text processing (depends on TransactionModule; the user's categories go into the prompt)
3. **QuickCaptureModule** - `POST /api/quick-capture` over the text pipeline, `POST /api/quick-capture/payment` for an Apple Pay payment sent ready — amount as is, only the category chosen (FT-176), and `POST /api/quick-capture/record` for a ready record of the iOS app — a quick chip, written exactly as it came (#655) (depends on VoiceProcessingModule)
4. **CategoryModule** - User categories (FT-099): 8 + 8 starters per user, rename, colour, hide; resolves the category of every record
5. **UserModule** - User management (telegramId → UUID resolution) and settings (FT-098)
6. **SubscriptionModule** - Premium subscriptions with Telegram Stars payments
7. **AccountModule** - Accounts (FT-101): balances on read, the total in сум, the account of every new record
8. **FxModule** - USD rate (FT-102): Central Bank rate by date, loaded at start and hourly until today's is in; the user's own rate
9. **BotMessageModule** - Bot record messages (FT-122): which records each confirmation shows and which keyboard screen is open (`bot_messages`), so «Изменить», «Вернуть» and `/undo` survive a restart; and the chat messages the bot handled (`handled_messages`, FT-172), so a message Telegram sends again after a restart changes nothing twice and its unsent confirmation goes out as the first would
10. **NotificationModule** - Notices the bot sends on its own: the daily summary at the chosen time on the user's clock and the summaries behind `/today` and `/month` (FT-124); the reminders after the audit — a goal at 80% of its limit and over it, a subscription the day before its charge, the audit on the 1st with «Позже» once (FT-133); each sent at most once (`notifications_log`). One that never left the machine waits there as `not_sent` with its `attempts` until its last day (`send_until`), then is kept `failed` with the reason; a summary missed by midnight comes the next morning from 08:00 as «Итоги за вчера», a goal reminder may come the next day (FT-164); a subscription reminder or an audit call whose day the bot was not running at their time gets a `failed` row «не ушло: ни одной попытки» the next day, and nothing is sent late (FT-173). To the owner of the Shortcut token only (`SHORTCUT_CAPTURE_OWNER` set with the token, otherwise off): «Два дня нет оплат Apple Pay» at the daily summary's time, when no `apple_pay` record came 2 full days after 8 of the 14 days before had one — once a silence (#451, `ApplePaySilenceNotifier`; one that did not leave is tried again the next day from 08:00, #458); and the day before the iOS build's signature ends, from 10:00 — «Подпись Kapelka на iPhone истекает завтра в …», once per date, from the date the iOS app sends with its token (`X-App-Signature-Expires`, kept in `app_signatures`; #450, `AppSignatureNotifier`). Depends on TransactionModule, UserModule and AuditModule (through the `ReminderSources` port); its schedulers run in the bot's process
11. **ExportModule** - «Скачать все записи» (FT-126): a CSV of all records and moves that are not deleted — `GET /api/export` downloads it, `POST /api/export/chat` sends it to the chat with the bot (`sendDocument`); reads TransactionModule and AccountModule through the `ExportSources` port
12. **AuthModule** - Web login through the bot (FT-128, decision Д4): a one-time link `t.me/<bot>?start=login_<token>` for 5 minutes (`login_tokens`), «Подтвердить» / «Это не я» in the bot, the browser's httpOnly session cookie read by `webSessionMiddleware` next to initData, «Выйти». No guest mode in the browser any more
13. **AuditModule** - Spending audit and goals (FT-130, FT-131): the audit rules over flexible categories, `audits` (candidates and decisions, carried to the next audit) and `goals`; `/api/audits`, `/api/goals`; reads TransactionModule and CategoryModule through the `AuditSources` port
14. **SyncModule** - The iOS app's copy without a connection (#480, contract `docs/knowledge-base/07-data-flow/ios-offline-sync.md`): `GET /api/sync` gives the changes after the phone's cursor by change numbers (`sync_seq`, set by 12 triggers on `transactions`, `accounts`, `account_moves`, `categories`; `sync_counter`, `sync_tombstones`), read in one snapshot through the read-only `SyncReadDataSource`, with `checks` and `reset`; before the snapshot «Карта» and the starter categories are made through the app's connection (`SyncSources`); the start removes tombstones older than 90 days. A missing trigger stops the start. The edit with `expected` (conflicts by groups of fields) lives in TransactionModule
15. **StatementImportModule** - Bank statements (#449): `POST /api/statements/parse` reads a TBC card statement or a Payme export (the xlsx file as the body, up to 5 MB on this route only) into one list of `StatementOperation` — Tashkent time, `amountMinor` in sums, `kind`, a stable `externalId` — and warnings for the rows it could not read (#624, `docs/knowledge-base/07-data-flow/statement-import.md`); writes nothing. xlsx is read without a library (zip through `zlib` within 50 MB for the whole file, the XML scanned forward in linear time, only the recognised sheet parsed); every operation carries its `status` (`completed` / `pending` / `other`). Matching (#625) and writing (#626) come next. A bank's receipt shared to the iOS app (#629): `POST /api/statements/receipt` takes the receipt's text the phone read (PDFKit / Vision) and gives the same operations (`source: receipt`, rules per bank in `domain/receipts/`: Payme, Uzum, Alif; TBC is one more rule file) for the same review and commit; its records are `source: receipt`

**No backend dashboard (#205).** `GET /api/dashboard/*` with `DashboardService`, `AlertService` and the premium-only insights is removed: Home reads `/api/transactions/totals` and `/api/accounts` (FT-111), Analytics reads `/api/analytics` (FT-120), the bot never read it.

**No debts (#265, decision 2026-11-04).** `/api/debts*`, the debt use cases, the free-tier debt limit (`activeDebts`) and the Mini App's debt screens are removed; they had left the interface with Д2. Records once written by a debt or its payment (`isDebtRelated`, `relatedDebtId`, `semanticType: debt`) are ordinary records: read, changed and deleted like any other; totals keep a `semanticType: debt` record out of income and expenses, as before (the repository does not read the link columns, so `isDebtRelated` alone changes nothing). The `debts` and `debt_payments` tables, their entities and `usage_limits.active_debts_count` stay with their rows (no migration). Since #266 nothing of the debt module is left: `src/modules/debt/`, the capture path's debt write, the bot's debt answer and the webapp's `debtKeys` are gone; only the entities for the tables stay.

**No budgets (#264, decision 2026-11-04).** `BudgetModule`, `/api/budgets/*` and the Mini App's budget screens are removed; they had left the interface with Д2. The `budgets` table and its rows stay: `src/shared/infrastructure/database/entities/Budget.ts` is kept only so the schema check matches the table, and dropping it is a change to real data that waits for a separate «да».

### Module Dependencies

```
TransactionModule (core)
    ↑
    └─── VoiceProcessingModule (CreateTransactionUseCase)
```

### Layer Structure

Each module follows Clean Architecture with 4 layers:

- **Domain** - Entities, repository interfaces, business rules
- **Application** - Use cases, services, business logic orchestration
- **Infrastructure** - Repository implementations, external services (OpenAI, Telegram)
- **Presentation** - Controllers, routes, request/response handling

### Entry Points

The application has two main delivery mechanisms:

1. **Express HTTP Server** (`src/delivery/web/express/`) - REST API под `/api` prefix
   и файлы Mini App. Заголовки безопасности (#832): у API — свои строгие (`securityHeaders`), у Mini App —
   `webAppSecurityHeaders.ts`: CSP (свои файлы и API, SDK Telegram, встроенный скрипт темы по sha256 из текущего
   index.html; `frame-ancestors` — только Telegram Web), `Referrer-Policy: no-referrer`, `Permissions-Policy`, HSTS в
   production. Новый внешний скрипт или адрес запроса в Mini App — сначала добавить его в CSP.
2. **Telegram Bot** (`src/delivery/messaging/telegram/`) - Bot commands и voice processing

### Data Flow

Voice commands → OpenAI `gpt-transcribe` (`WHISPER_MODEL`) → parsing with `gpt-6-luna` (`OPENAI_MODEL`) → Transaction Creation → Database (SQLite via TypeORM)
Text input → parsing with `gpt-6-luna` → Transaction Creation → Database
HTTP API → Controller → Use Case → Repository → Database

## Module Dependencies

```mermaid
graph TD
    TM[TransactionModule<br/>CRUD + Analytics]
    VM[VoiceProcessingModule<br/>Voice/Text Processing]
    SM[SubscriptionModule<br/>Premium + Payments]
    UM[UserModule<br/>Users + Settings]
    CM[CategoryModule<br/>User Categories]
    AM[AccountModule<br/>Accounts + Balances]
    FM[FxModule<br/>USD rate]
    QM[QuickCaptureModule<br/>Quick capture API]
    BMM[BotMessageModule<br/>Bot record messages]
    NM[NotificationModule<br/>Daily summary, /today, /month,<br/>goal + audit reminders,<br/>Apple Pay silence,<br/>iOS signature]
    EM[ExportModule<br/>All records as CSV]
    AuM[AuthModule<br/>Web login through the bot]
    AuD[AuditModule<br/>Spending audit + goals]
    SyM[SyncModule<br/>iOS copy: GET /api/sync]
    SIM[StatementImportModule<br/>TBC / Payme statements → operations,<br/>review against the records, commit of the accepted]

    VM -->|depends on| TM
    VM -.->|frozen capture path, until #266| DeM
    DeM -->|linked record| TM
    TM -.->|setSubscriptionDependencies| SM
    TM -.->|setCategoryResolver| CM
    TM -.->|setAccountResolver| AM
    AM -.->|default account| UM
    AM -.->|first launch done: onboardedAt| UM
    AM -.->|rates: AccountModulePorts| FM
    FM -.->|own rate in settings| UM
    VM -.->|categories for the prompt| CM
    QM -->|depends on| VM
    NM -->|totals + analytics| TM
    NM -->|users + settings| UM
    NM -.->|audit, goals, answers: ReminderSources| AuD
    EM -.->|records: ExportSources| TM
    EM -.->|accounts + moves: ExportSources| AM
    AuM -.->|session names: users table| UM
    AuD -.->|records + rate: AuditSources| TM
    AuD -.->|categories: AuditSources| CM
    SM -.->|grant: GrantTargets| UM
    SyM -.->|before the snapshot: «Карта»| AM
    SyM -.->|before the snapshot: starter categories| CM
    SIM -.->|review: records, moves, accounts, categories| TM
    SIM -.->|prepare a record: StatementCommitSources| TM
    SIM -.->|accounts + balances: StatementCommitSources| AM

    style TM fill:#4CAF50,stroke:#2E7D32,color:#fff
    style DeM fill:#BDBDBD,stroke:#757575,color:#000,stroke-dasharray: 5 5
    style VM fill:#FF9800,stroke:#E65100,color:#fff
    style SM fill:#FFD700,stroke:#B8860B,color:#000
    style UM fill:#00BCD4,stroke:#00838F,color:#fff
    style CM fill:#8BC34A,stroke:#558B2F,color:#fff
    style QM fill:#FFB74D,stroke:#E65100,color:#000
```

## Module Overview

| Модуль | Роль | Зависимости | Ключевые файлы |
|--------|------|-------------|----------------|
| **TransactionModule** | Core: транзакции и аналитика | Независимый при создании; позже получает Subscription + User через `setSubscriptionDependencies()` | `transactionModule.ts` |
| **VoiceProcessingModule** | AI обработка голоса/текста | TransactionModule, категории пользователя для промпта, выученные слова для правила догадки о категории (FT-138) | `voiceProcessingModule.ts` |
| **QuickCaptureModule** | `POST /api/quick-capture` поверх текстового разбора; `POST /api/quick-capture/payment` — оплата Apple Pay готовой суммой (FT-176, `RecordPaymentUseCase`); `POST /api/quick-capture/record` — готовая запись iOS-приложения: чип частой траты, как есть (#655); что фраза не записала (`notWritten`, `withoutAmount`) хранится по `clientId` в `capture_leftovers` для ответа на повтор (#440, порт `CaptureLeftoversStore`) | VoiceProcessingModule | `quickCaptureModule.ts` |
| **AccountModule** | Счета (FT-101): остатки на чтении, итог в сумах, счёт новой записи | Независимый; TransactionModule получает его как `AccountResolver`; счёт по умолчанию — из настроек UserModule | `accountModule.ts` |
| **FxModule** | Курс доллара (FT-102): ЦБ по датам, свой курс, действующий курс | Свой курс хранится в настройках UserModule; AccountModule получает его как `EffectiveRateProvider` | `fxModule.ts` |
| **CategoryModule** | Категории пользователя (FT-099): 8 + 8 стартовых, переименование, цвет, скрытие; разрешение категории записи | Независимый; TransactionModule получает его как `CategoryResolver` | `categoryModule.ts` |
| **SubscriptionModule** | Premium подписки + Telegram Stars | UserModule через порт `GrantTargets` — premium админ выдаёт только существующему пользователю (#230; подключается в `createModules()`) | `subscriptionModule.ts` |
| **UserModule** | Пользователи и их настройки (FT-098) | Независимый | `userModule.ts` |
| **BotMessageModule** | Сообщения бота о записях (FT-122): какие записи показывает подтверждение и какой экран кнопок открыт — таблица `bot_messages`, кнопки и `/undo` переживают перезапуск | Независимый; записи меняет бот через use cases TransactionModule | `botMessageModule.ts` |
| **NotificationModule** | Уведомления бота: итоги дня в выбранное время по часам Ташкента (`DEFAULT_TIME_ZONE`) и итоги для `/today` и `/month` (FT-124); напоминания после ревизии — цель на 80% и сверх лимита, подписка накануне списания, ревизия 1-го числа и «Позже» один раз (FT-133); владельцу токена Shortcut — «Два дня нет оплат Apple Pay» (#451) и напоминание накануне конца подписи iOS-сборки (#450); каждое — не больше одного раза (`notifications_log`) | TransactionModule (сервис итогов FT-103, аналитика FT-120, записи Apple Pay — порт `ApplePayPayments`), UserModule (пользователи и настройки), AuditModule (ревизия, цели и ответы на напоминания — порт `ReminderSources`) | `notificationModule.ts` |
| **AuthModule** | Вход в браузере через бота (FT-128, Д4): одноразовая ссылка `t.me/<bot>?start=login_<token>` на 5 минут, «Подтвердить» / «Это не я» в боте, сессия браузера — httpOnly-cookie; `login_tokens` | Независимый; имена для `GET /api/auth/session` — из UserModule в контроллере; сессию читает `webSessionMiddleware` в Express | `authModule.ts` |
| **AuditModule** | Ревизия трат и цели (FT-130 правила, FT-131 хранение): ревизия прошлого месяца открывается при первом запросе и хранит кандидатов с решениями (`audits`), «Готово» делает цели (`goals`) — лимит с дня ревизии, сравнение с теми же днями прошлого месяца, подписки «Уже отменено» / «Напомнить»; неразобранное приходит в следующую ревизию | TransactionModule (записи, первая запись, курс через сервис итогов FT-103) и CategoryModule через порт `AuditSources` (подключается в `createModules()`) | `auditModule.ts` |
| **SyncModule** | Копия iOS без связи (#480): `GET /api/sync` — изменения после курсора телефона по номерам изменений (`sync_seq` от триггеров), одним снимком через соединение только для чтения, `checks` остатков и месяца, `reset`; уборка надгробий старше 90 дней при старте | AccountModule и CategoryModule до снимка (порт `SyncSources`: «Карта» и стартовые категории), внутри снимка — свои экземпляры репозиториев счетов, записей, настроек и курса над `SyncReadDataSource` | `syncModule.ts` |
| **StatementImportModule** | Выписки банка (#449): `POST /api/statements/parse` — выписка TBC или выгрузка Payme (xlsx в теле, до 5 МБ) в один список операций `StatementOperation` с устойчивым `externalId` и предупреждения о нечитаемых строках (#624); разбор в базу ничего не пишет. `POST /api/statements/review` (#625) — сопоставление операций с записями и перемещениями пользователя: уже есть, новые с угаданной категорией, перемещения, вопросы, пропущенные; только чтение. `POST /api/statements/commit` (#626) — принятое одним действием и один раз: записи (`source: statement`), перемещения и `statement_imports`; порт `StatementImportLedger` — «уже записано?» для сверки. `POST /api/statements/receipt` (#629) — текст чека Payme, Uzum или Alif в операции той же формы (`source: receipt`) для тех же сверки и записи | Разбор — независимый; сверка читает счета, записи, перемещения, категории и выученные магазины через порт `StatementReviewSources` (`setReviewSources` в `createModules()`) и журнал `StatementImportLedger`; запись — TransactionModule (`prepare`) и AccountModule (счета, остатки) через порт `StatementCommitSources` (`commitSourcesFrom` в `createModules()`) | `statementImportModule.ts` |
| **ExportModule** | «Скачать все записи» (FT-126): CSV всех неудалённых записей и перемещений — скачивание в браузере (`GET /api/export`) или файл в чат с ботом (`POST /api/export/chat`, `sendDocument`) | TransactionModule и AccountModule через порт `ExportSources` (подключается в `createModules()`); Bot API — по токену бота | `exportModule.ts` |

---

## 1. TransactionModule

**Файл:** [`src/modules/transaction/transactionModule.ts`](../../../src/modules/transaction/transactionModule.ts)

### Назначение
Core module системы — управление финансовыми транзакциями и аналитикой.

### Use Cases
- `CreateTransactionUseCase` - создание транзакции
- `GetTransactionHistoryUseCase` - история с поиском и фильтрами (FT-107); список всех записей всех пользователей ушёл
  в FT-107, `getAll()` репозитория без вызовов — в #273
- `UpdateTransactionUseCase` - обновление транзакции; правка категории учит разбор через порт `CategoryLessons`
  (FT-184, `application/teachCategoryCorrection.ts`, реализует `TransactionLearningService`): сначала снимает уроки
  записи (`unlearnRecord`), затем учит магазин оплаты целиком или слова фразы (`lessonWordsOf`, без слов оплаты и
  названий счетов — `AccountResolver.accountNames`); своя категория без `presetKey` не учит
- `DeleteTransactionUseCase` - удаление транзакции

- `GetMonthAnalyticsUseCase`, `GetCategoryAnalyticsUseCase` - аналитика «Пастели» с честным сравнением (FT-120): `GET /api/analytics`, `GET /api/analytics/categories/:id`, каждый в своём файле; общее чтение месяца — `application/analyticsFrame.ts`; правила — `domain/monthAnalytics.ts`, суммы — через `PeriodTotalsService`; категорию ищет порт `CategoryResolver.findForUser`

### Services
- `PeriodTotalsService` - итоги периода (FT-103): одно правило для главной, аналитики и итогов бота. Старая аналитика
  `AnalyticsService` (`/api/transactions/analytics/*/:userId`) удалена в #273 — ниже, «Архив записей и старая аналитика»

### Repository
- Interface: `src/modules/transaction/domain/transactionRepository.ts`
- Implementation: `SqliteTransactionRepository` (TypeORM)

### Module Creation
```typescript
const transactionModule = TransactionModule.create();
// Внутри: RepositoryFactory.createTransactionRepository()
```

---

## 2. SubscriptionModule

**Файл:** [`src/modules/subscription/subscriptionModule.ts`](../../../src/modules/subscription/subscriptionModule.ts)

### Назначение
Freemium модель с Telegram Stars: лимиты для free tier, безлимит для premium.

### Tier System

| Tier | Транзакции | Голосовые | Аналитика |
|------|------------|-----------|-----------|
| **Free** | 50/месяц | 10/месяц | Скрыта |
| **Premium** | ∞ | ∞ | Полная |

Лимит активных долгов (5 у free) удалён вместе с долгами в #265: `limitType: 'debts'` и `limits.activeDebts` больше
нет. Колонка `usage_limits.active_debts_count` осталась со своими строками, её никто не читает.

### Subscription Sources
- `payment` - оплата через Telegram Stars (100 Stars/месяц)
- `trial` - 14-дневный пробный период; с #320 новый trial ничем не запускается, прежние строки читаются
- `gift` - подарок от админа (на определенный период)
- `lifetime` - пожизненный доступ

### Use Cases
- `CreateSubscriptionUseCase` - создание подписки после оплаты
- `GetSubscriptionUseCase` - получение статуса подписки с лимитами
- `CheckLimitUseCase` - проверка лимита перед действием; зовёт бот (`subscriptionMiddleware`), HTTP-маршрута нет (#320)
- `IncrementUsageUseCase` - увеличение счетчика после действия
- `GrantPremiumUseCase` - выдача premium админом; id, которого нет в `users`, — `NotFoundError` (404), подписка не создаётся (#230); `grantedBy` — Telegram id вошедшего админа, а не текст из тела запроса (#320)
- `CancelSubscriptionUseCase` - отмена подписки; зовёт бот (`/cancel_subscription`), HTTP-маршрута нет (#320)

`StartTrialUseCase` убран в #320: его вызывал только маршрут `POST /api/subscription/start-trial`, у которого не было потребителей.

HTTP (#320): `GET /api/subscription/:userId` — статус вошедшего пользователя; `POST /api/subscription/grant` — выдача админом. `POST /check-limit`, `/cancel`, `/start-trial` убраны — `404`.

### Services
- `SubscriptionService` - проверка premium статуса, обработка истекших подписок

### Entities
- `Subscription` - подписка с tier, source, status, payment info
- `UsageLimit` - счетчики использования для free tier

### Repository
- Interface: `subscriptionRepository.ts`, `usageLimitRepository.ts`
- Implementations: TypeORM (SQLite)

### Key Dependency (`GrantTargets`, #230)
```typescript
// createModules(): выдача premium спрашивает UserModule, есть ли такой пользователь
const grantTargets = { exists: (userId: string) => userModule.exists(userId) };
new SubscriptionModule(subscriptionRepository, usageLimitRepository, grantTargets, { freeLimitsEnabled })
```

**Почему зависимость?**
У `subscriptions.user_id` нет внешнего ключа: без вопроса UUID, которого нет в `users`, получал подписку ни для
кого. Telegram id в `userId` маршрута выдачи резолвит в UUID `createUserResolutionMiddleware` до контроллера.

### User ID Resolution

Свои маршруты подписки берут пользователя из входа (FT-162): `requireAuth, verifyOwnership,
createResolveCurrentUserMiddleware`, controller читает `currentUserId(req)` — UUID вошедшего пользователя. `userId` в пути
или теле только проверяется: чужой — `403`. Гостей нет: ветка `guest_*` с бесплатным тарифом по умолчанию удалена в #206.

```typescript
// В SubscriptionController
const userId = currentUserId(req); // UUID вошедшего пользователя
const status = await this.subscriptionModule.getGetSubscriptionUseCase().execute(userId);
```

### Telegram Stars Integration
```typescript
// Отправка invoice
await telegram.sendInvoice(chatId, {
  title: 'Premium',
  payload: JSON.stringify({ userId, type: 'premium' }),
  provider_token: '', // ПУСТАЯ СТРОКА для Stars!
  currency: 'XTR',
  prices: [{ label: 'Premium', amount: 100 }],
});

// КРИТИЧНО: ответить в течение 10 сек!
bot.on('pre_checkout_query', async (ctx) => {
  await ctx.answerPreCheckoutQuery(true);
});
```

### Middleware
- Express: нет. `requirePremium` удалён в #205 вместе с платными insights дашборда, `checkLimit` и `incrementUsage`
  (их никто не подключал) — в #220
- Telegram: `createTelegramCheckLimitMiddleware` на тексте и голосе, `checkTelegramLimit` — для ответа на «Сколько?»
  (FT-123); `createTelegramRequirePremiumMiddleware` удалён в #220, `createTelegramIncrementUsageMiddleware` и
  `createUsageWarningMiddleware` (их никто не подключал) — в #231

---

## 3. VoiceProcessingModule

**Файл:** [`src/modules/voiceProcessing/voiceProcessingModule.ts`](../../../src/modules/voiceProcessing/voiceProcessingModule.ts)

### Назначение
AI-powered обработка голосовых сообщений и текстового ввода в транзакции.

### Use Cases
- `ProcessVoiceInputUseCase` - OGG → MP3 → Whisper → GPT → Transaction
- `ProcessTextInputUseCase` - Text → GPT → Transaction
- Оба после разбора пишут записи одним кодом — `ParsedRecordWriter` (`application/writeParsedRecords.ts`, #301):
  сверка суммы с «сум», пометка «вернули», запись каждого пункта

### Services
- `OpenAITranscriptionService` - Whisper transcription + GPT parsing

### Key Dependency
```typescript
new ProcessVoiceInputUseCase(
  transcriptionService,
  transactionModule.getCreateTransactionUseCase() // Создание транзакции
)
```

**Почему зависимость?**
После парсинга транзакции из голоса/текста, нужно сохранить её через `CreateTransactionUseCase`.

**Порты (domain):** `UserCategorySource` (`categoryPrompt.ts`, реализует `CategoryCatalog`) — категории для
промпта; `LearnedCategoryWords` (`categoryGuess.ts`, реализует `TransactionLearningService`) — выученные слова
по ключу стартовой категории: категория, которую они дают, не догадка ИИ (FT-138, `docs/pastel/api.md`).

---

## 4. UserModule

**Файл:** [`src/modules/user/userModule.ts`](../../../src/modules/user/userModule.ts)

### Назначение
Управление пользователями и резолв внешних идентификаторов (`telegramId` → внутренний UUID).

### Использование
`SubscriptionController` и роутер транзакций используют модуль, чтобы принять `telegram_id` во внешнем API и работать с UUID внутри. Маршруты вехи 10 берут пользователя только из авторизации через `createCurrentUserMiddleware(userModule)`.

Своих маршрутов у пользователя нет (#274): `/api/users*` никто не вызывал, и `PUT` писал часовой пояс без проверки. Пользователь создаётся только `getOrCreate` при первом запросе или сообщении боту (FT-140); `users.timezone` никто не меняет и с #275 никто не читает — уведомления и бот берут `DEFAULT_TIME_ZONE`: все на часах Ташкента, как дни записей.

Знакомого пользователя `getOrCreate` только читает (#335): раньше каждый запрос и каждое сообщение боту писали `users.last_seen_at`, и любое чтение было записью в SQLite — при занятом файле оно падало раньше use case. Колонку никто не читал; она осталась в схеме без миграции, но её больше никто не пишет. Вместе с ней на каждом запросе двигался `users.updated_at` — теперь он не меняется на чтении; его тоже никто не читает. Чтения экранов Mini App у знакомого пользователя не меняют ни одной строки — `tests/readsWriteNothing.test.ts`.

### Настройки (FT-098)
`GetUserSettingsUseCase`, `UpdateUserSettingsUseCase` и таблица `user_settings`; маршрут `GET/PATCH /api/settings`. Контракт — [`docs/pastel/api.md`](../../pastel/api.md).

### «Удалить мои данные» (#773)
`DeleteMyDataUseCase` удаляет всё, что хранится о человеке, одной транзакцией (`SqliteUserDataEraser`,
список таблиц — `USER_DATA_TABLES`): строки находятся и по UUID, и по Telegram id (старые строки). Своё обучение
категориям (`data/learning/<user>/`) забывает `TransactionLearningService.forget`; владелец старых общих файлов
после этого начинает с seed, как новичок. Вызывают `/delete_my_data` в боте (вопрос с «Удалить всё» / «Оставить»)
и `DELETE /api/me/data` из «Ещё» Mini App. Новая таблица с колонкой пользователя без записи в `USER_DATA_TABLES`
роняет `tests/deleteMyData.test.ts`.

### Срок подписи iOS-сборки (#450)
`rememberAppSignature` хранит в `app_signatures` дату окончания подписи, которую iOS-приложение шлёт с токеном
(`X-App-Signature-Expires`, `createAppSignatureMiddleware` в `buildServer`); `listAppSignatures` отдаёт её с
пользователем — для напоминания бота. Не настройка: `GET /api/settings` её не показывает.

---

## 5. CategoryModule

**Файл:** [`src/modules/category/categoryModule.ts`](../../../src/modules/category/categoryModule.ts)

### Назначение
Категории пользователя (FT-099, решение Д5). У каждого 8 расходных и 8 доходных стартовых категорий из дизайна; их можно переименовать, перекрасить в один из 8 пастельных цветов, скрыть («Другое» не скрывается) и добавить свои. Запись хранит `category_id`.

### Состав
- `CategoryCatalog` — создаёт стартовый набор при первом обращении, реализует порт `CategoryResolver` модуля транзакций и `UserCategorySource` модуля разбора.
- `categoryPresets.ts` — стартовые категории и перевод старых 26 + 7 id, названий и синонимов в новые с учётом типа записи.
- `ListCategoriesUseCase`, `CreateCategoryUseCase`, `UpdateCategoryUseCase` — `GET/POST /api/categories`, `PATCH /api/categories/:id`.
- `DeleteCategoryUseCase` — `DELETE /api/categories/:id` (FT-127): «Отменить» после «Категория добавлена» удаляет свою категорию, пока в ней нет записей (удалённые тоже считаются); стартовую и «Другое» — нет.

### Как запись получает категорию
`CreateTransactionUseCase` и обновление спрашивают `CategoryResolver`: id категории (новые клиенты) → своё название без учёта регистра → старый id, название или синоним через стартовую категорию → «Другое» того же типа. Автоматические пути (ИИ, быстрый разбор текста) не кладут запись в скрытую категорию. Смена типа без новой категории переносит запись в одноимённую категорию другого типа или в его «Другое».

---

## 6. AccountModule

**Файл:** [`src/modules/account/accountModule.ts`](../../../src/modules/account/accountModule.ts)

### Назначение
Счета пользователя (FT-101): наличные, карта, доллары. Счёт скрывают, а не удаляют. Пользователю без счетов создаётся «Карта» (UZS); при миграции на неё переехала вся история.

### Состав
- `AccountBook` — создаёт «Карту» при первом обращении, считает остатки (`summary`) и итог видимых счетов в сумах (доллары — через порт `EffectiveRateProvider`, FT-102), реализует порт `AccountResolver` модуля транзакций: выбранный счёт; иначе среди видимых счетов в валюте записи — названный в тексте, затем по виду («нал», «картой»), затем по валюте; иначе счёт по умолчанию из настроек, иначе первый видимый (FT-103). Скрытый счёт для новой записи не выбирается.
- `SqliteAccountRepository.balanceChanges` — остаток считается на чтении одним запросом, без кэша: записи в валюте счёта и неудалённые перемещения с даты открытия; в день открытия — только записанные с момента первого запуска (`opening_at`, FT-163). То же правило для одной операции — `countsInBalance` в `domain/account.ts`, его берёт экран счёта.
- `ListAccountsUseCase`, `CreateAccountUseCase`, `UpdateAccountUseCase` — `GET/POST /api/accounts`, `PATCH /api/accounts/:id`.
- `DeleteAccountUseCase` (FT-118) — `DELETE /api/accounts/:id`: «Отменить» сразу после «Счёт добавлен». Удаляет только счёт без записей и перемещений (удалённые тоже считаются), проверка и удаление — один запрос; иначе `409`, такой счёт скрывают.
- Перемещения (FT-104, таблица `account_moves`): `CreateMoveUseCase` (перевод, обмен с курсом сделки и курсом ЦБ на дату через порт `CbuRateOnDate`, корректировка до введённого остатка), `SetMoveDeletedUseCase` (мягкое удаление и восстановление) — `POST /api/moves`, `DELETE /api/moves/:id`, `POST /api/moves/:id/restore`. Перемещения — не записи, поэтому в аналитику не попадают.
- `GetAccountOperationsUseCase` — `GET /api/accounts/:id/operations`: записи счёта (через порт `AccountRecordSource`, его даёт TransactionModule) и перемещения по дням; с `from` — ещё `earlierDate`, день последней операции раньше окна (экран счёта читает окнами, FT-118).
- `CompleteFirstLaunchUseCase` (FT-109) — `POST /api/accounts/opening-balances`: наличные, карта и доллары становятся начальными остатками «Наличных», «Карты» и «Долларов» с датой сегодня (существующий счёт той же валюты переиспользуется, недостающий создаётся), затем ставится `onboardedAt`. Готов ли первый запуск — через порт `FirstLaunchProgress`; его реализует UserModule (`onboardedAt`, `markOnboarded`), подставляется в `createAccountRoutes`.

---

## 7. FxModule

**Файл:** [`src/modules/fx/fxModule.ts`](../../../src/modules/fx/fxModule.ts)

### Назначение
Курс доллара (FT-102). Курс ЦБ Узбекистана хранится по датам в `fx_rates`, загружается при старте и раз в час, пока нет курса на сегодня; без ответа действует последний известный. Свой курс пользователя — в `user_settings` (`fx_own_rate_minor`, `fx_own_since`) — действует вместо курса ЦБ.

### Состав
- `FxRateService` — `refreshUsd`, `cbuRateOn(date)` (для обменов FT-104), `effectiveUsdRate(userId)` (порт `EffectiveRateProvider` модуля счетов), `setOwnRate`.
- `HttpCbuClient` — запрос к ЦБ с таймаутом 10 с; любая ошибка — «нет ответа», без падения.
- `GET /api/rates/usd`, `PUT` и `DELETE /api/rates/usd/own`; `PUT` с `since` возвращает прежний свой курс с его датой («Отменить» в шторке курса, FT-119).

---

## 8. BotMessageModule

**Файл:** [`src/modules/botMessage/botMessageModule.ts`](../../../src/modules/botMessage/botMessageModule.ts)

### Назначение
Сообщения бота о записях (FT-122). Подтверждение в чате — одно сообщение на фразу; таблица `bot_messages` хранит,
какие записи оно показывает (`record_ids`), какой экран кнопок под ним открыт (`mode`: подтверждение, «Изменить»,
сумма, категория, счёт, дата; с FT-123 — `large`, крупная сумма до подтверждения), последнюю правку и догадки о
категории (`state`; с FT-123 там же «45» → 45 000, названное без суммы, строки «не записал», отказ от крупной суммы),
что бот расслышал (`heard`) и открытый вопрос (`question`, FT-123: выводится из `mode` и `state`). Поэтому
«Изменить», «Вернуть», ответ суммой, «Сколько?» и `/undo` работают и после перезапуска. С FT-172 таблица
`handled_messages` помнит сообщения чата, которые бот обработал (по client id `tg-<bot>-<chat>-<message>`, два дня):
какое сообщение бота изменил ответ на «Сумму» или `/undo` и какое подтверждение записей вот-вот уйдёт — так
сообщение, которое Telegram прислал снова после перезапуска, ничего не меняет второй раз, а не ушедшее подтверждение
уходит таким же, как первое.

### Состав
- `BotMessageLog` — `remember`, `find(chat, message)`, `recent(chat)` (для `/undo`), `awaitingAmount(chat)` (открытый
  вопрос чата — один за раз), `otherQuestions(message)`, `save`; с FT-172 — `handled(clientId)`, `markHandled`,
  `keepConfirmation`, `dropConfirmation` (домен — `handledMessage.ts`).
- Домен — `openQuestion(mode, state)`: что чат ждёт следующим текстом. Тип названного без суммы
  (`ItemWithoutAmount`) берётся из домена VoiceProcessingModule.
- `SqliteBotMessageRepository` — TypeORM; строка на сообщение, уникальна пара `chat_id` + `message_id`.
- Сами записи модуль не трогает: бот меняет их через use cases TransactionModule (`Update`, `Delete`, `Restore`) и
  рисует сообщение заново из базы (`src/delivery/messaging/telegram/utils/recordMessageView.ts`).

---

## 9. NotificationModule

**Файл:** [`src/modules/notification/notificationModule.ts`](../../../src/modules/notification/notificationModule.ts)

### Назначение
Сообщения, которые бот присылает сам (FT-124, FT-133, `docs/pastel/components/BotNotice.md`). Итоги дня: в
выбранное время (`dailySummaryTime`, 20:00–23:00, по умолчанию 21:00) по часам Ташкента (`DEFAULT_TIME_ZONE`;
колонку `users.timezone` с #275 никто не читает) — сумма за день, до 3 категорий и строка о месяце; в день без
записей — «Трат правда не было?», не больше 2 вечеров подряд и снова после записи, но не до первой записи пользователя. Пришедший после выбранного
времени получает первые итоги на следующий день. Те же итоги отвечают на `/today` и `/month`.

Напоминания после ревизии (FT-133, доска «Бот · напоминания»): цель «Вдвое меньше» — один раз на 80% лимита с дня
ревизии и один раз сверх него, днём (10:00–22:00 по часам Ташкента); подписка или тариф с «Напомнить» — в день
напоминания (накануне списания) с 10:00, с «Отменено | Оставить»; ревизия — 1-го числа в `auditTime`, пока в ней есть
траты на проверку, с «Открыть ревизию ↗» и «Позже» — «Позже» зовёт ещё раз на следующий день в то же время, один раз.
Всё — пока включены «Звать на ревизию» (`auditEnabled`) и «Цели и подписки» (`goalAlertsEnabled`).

Опоздавшее догоняем (FT-164, решение 2026-10-29): итоги дня, не ушедшие до полуночи (нет сети или бот не работал весь
вечер), приходят на следующее утро с 08:00 и до конца того дня как «Итоги за вчера · 14 октября» — только за вчера, не
очередью за несколько дней. Догоняется только пользователь, у которого в журнале есть строка `daily_summary` за любой
день раньше вчерашнего — какая угодно, `sent`, `skipped` или `failed`: о новом пользователе бот ничего не знает. Строка
о месяце — до того дня, без записей, сделанных после. Свои итоги дня приходят как обычно; время итогов — 20:00–23:00,
поэтому вчерашние всегда приходят раньше сегодняшних (будь время итогов раньше 08:00, сегодняшние пришли бы первыми).
Напоминание о цели может прийти на следующий день; подписка и ревизия — только в свой день. Подписка и ревизия, чей день
бот пропустил целиком (не работал в их время), не догоняются, но на следующий день получают строку `failed` «не ушло:
ни одной попытки» — ревизия, только если в тот день было что звать (FT-173).

Заметка «Два дня нет оплат Apple Pay» (#451) — только владельцу токена Shortcut (`SHORTCUT_CAPTURE_OWNER`, и только
если токен задан вместе с ним; иначе правило выключено): записей с `source = apple_pay` нет 2 полных дня и сегодня до
сих пор, а за 14 дней до них они были хотя бы в 8 (`APPLE_PAY_SILENCE_RULES`, константы). Приходит во время итогов дня
(`dailySummaryTime`) по часам Ташкента — и при выключенных итогах: заметка о пропавших записях, не итог. Без кнопок.
Один раз на «тишину»: её период — день последней оплаты, пока тишина длится, он тот же; оплаты вернулись и снова
пропали — новый день, новая заметка. Не ушедшая с машины пробуется до конца следующего дня, пока тишина длится (как
цель); на следующий день — с 08:00, как «Итоги за вчера», а не со времени итогов: о пропавших записях полезнее узнать
утром (#458). Утром берётся только не ушедшая заметка, новая тишина по-прежнему — со времени итогов. День, который бот
пропустил целиком, следа не оставляет — тишина не про день, первый тик после запуска скажет о ней, если она ещё длится.

Вторая заметка о той же тишине возможна и оставлена намеренно (#458): если после заметки удалить последнюю оплату
Apple Pay или задним числом придёт оплата между ней и началом тишины (из офлайн-очереди iOS), день последней оплаты —
период заметки — меняется, и тишина считается новой. Случай редкий, лишняя заметка безвредна; помнить «уже сказано»
через период дороже, чем она.

Напоминание «Подпись Kapelka на iPhone истекает завтра в 15:15» (#450) — тоже только владельцу токена Shortcut. Дату
конца подписи iOS-приложение шлёт с каждым запросом с токеном (`X-App-Signature-Expires`), сервер хранит последнюю в
`app_signatures` (UserModule, `listAppSignatures`). Приходит накануне по часам Ташкента, с 10:00
(`APP_SIGNATURE_REMINDER_RULES`), ниже — «Переподпишите сборку: подключите iPhone к маку и нажмите Run в Xcode.» Без
кнопок. Один раз на дату: новая сборка — новая дата, новое напоминание. Не ушедшее с машины пробуется до конца своего
дня (в нём «завтра»), потом `failed`; день, который бот пропустил целиком, на следующий день получает строку `failed`
«не ушло: ни одной попытки», задним числом не отправляется (как подписка, FT-173). След — только за вчера: бот не
работал и в день после напоминания — строки нет совсем. Так и оставлено (#460), как у подписок и ревизии: о самой
подписи говорит строка в настройках iOS, а след за давний простой в журнале никто не ищет.

### Состав
- Домен — `dailySummary.ts`: часы получателя (`localClock`, у всех — Ташкент, `DEFAULT_TIME_ZONE`), когда итоги
  пора слать (`isSummaryDue`), что в них (`DaySummary`, `MonthSummary`), правила `DAILY_SUMMARY_RULES`; `notificationLog.ts` — строка журнала и порт
  репозитория; `reminders.ts` (FT-133) — правила напоминаний `REMINDER_RULES` (80%, дневные часы), что они говорят
  (`ReminderNotice`) и порт `ReminderSources` к модулю ревизии; `noticeWindow.ts` (FT-164) — до какого дня не ушедшее
  пробуется снова (`lastDayToSend`), с какого часа догоняется вчерашнее (`NOTICE_WINDOW.catchUpFrom`, 08:00) и что
  пишется в `error` при закрытии (`notSentReason`).
- `noticeAttempts.ts` (FT-164) — общий для обоих планировщиков цикл попытки: занять новое или забрать не ушедшее
  (`claimOrTake`, `takeOpen` — атомарный `UPDATE … SET attempts = attempts + 1 WHERE status = 'not_sent'`), оставить ждать
  (`leaveNotSent`: `sending` → `not_sent` с ошибкой), закрыть просроченное (`closeExpired`: `not_sent` → `failed` с
  причиной «не ушло: нет сети, N попыток, последняя ошибка …»). Строку `sending` не забирает никто — не больше одного раза.
- `SummaryService` — итоги дня и месяца. Числа — из TransactionModule: `GetPeriodTotalsUseCase.forPeriod` (тот же
  сервис итогов, что у плиток главной) и `GetMonthAnalyticsUseCase` (сравнение с теми же днями прошлого месяца).
- `DailySummaryNotifier` — планировщик: раз в минуту смотрит часы каждого пользователя; день сначала занимается в
  `notifications_log` (уникальны пользователь + вид + период), потом читается и отправляется — второй тик,
  перезапуск или второй процесс его не повторят. Не дошедшее (бот заблокирован, таймаут, сброс соединения) остаётся
  `failed` и в тот день не повторяется. Запрос, который точно не ушёл с машины (`ENOTFOUND` / `EAI_AGAIN` после сна,
  `ECONNREFUSED`), отправитель бота бросает как `NoticeNotSentError`: строка остаётся `not_sent` с числом попыток
  (`attempts`) и ошибкой, итог пробуется каждую минуту до конца дня — и после перезапуска (FT-144, FT-164). Первый тик
  следующего дня (раз в день на пользователя): вчерашние итоги, которые не ушли или вовсе не пробовались (строки нет,
  а за какой-нибудь день раньше вчерашнего строка `daily_summary` есть — `hasEarlier`), получают строку
  `daily_summary_late` в ожидании (`not_sent`, 0 попыток) — с 08:00 она уходит как «Итоги за вчера» (`summarySender` с
  `late`) и пробуется до конца дня; всё просроченное закрывается `failed` с причиной, без попыток — «не ушло: ни одной
  попытки» (бот не работал или итоги были выключены — по журналу не различить). Месяц в итогах дня считается до этого
  дня (`throughToday` у `GetMonthAnalyticsUseCase`; экран аналитики и `/month` — весь месяц, FT-141). Пустой вчерашний
  день — тот же вопрос «Трат правда не было?» с подсказкой «вчера обед 45к», он считается в «2 вечера подряд»
  (`lastSent` по обоим видам). «Да, не было» сохраняет ответ, только пока за день нет записей (`answerNoSpending`) — в
  строке того вопроса, что ушёл (вечером или утром), и оставляет заголовок «за вчера»; если запись уже есть, вопрос
  превращается в итоги дня.
- `RemindersNotifier` (FT-133) — планировщик напоминаний, раз в минуту рядом с итогами дня; каждое напоминание
  занимается в `notifications_log` (`goal_near` / `goal_over` — id цели, `subscription` — id цели и день напоминания,
  `audit` / `audit_again` — месяц ревизии) и уходит не больше одного раза; не ушедшее с машины ждёт `not_sent` и
  пробуется, пока напоминание «пора»: цель — до конца следующего дня после первой попытки, остальное — до конца дня
  первой попытки; первый тик после этого закрывает его `failed` с причиной (FT-144, FT-164). Первый тик дня (раз в день
  на пользователя) смотрит вчерашний день: подписка с «Напомнить» без строки за вчера и ревизия 1-го числа без строки,
  где было что звать (`open`, `left > 0`), занимаются в ожидании с последним днём «вчера» и сразу закрываются `failed`
  «не ушло: ни одной попытки» — след без отправки задним числом, только за вчера (FT-173). Цель, сразу ушедшая сверх лимита, получает
  только второе сообщение, первое остаётся `skipped`. «Позже» (`answerAuditLater`) пишет `answer = 'later'` и `due_on` —
  завтра; «Отменено» и «Оставить» (`answerSubscription`) идут в модуль ревизии через `ReminderSources`. Общий таймер
  обоих планировщиков — `Ticker` (`application/ticker.ts`).
- `ApplePaySilenceNotifier` (#451) — свой планировщик заметки «Два дня нет оплат Apple Pay», раз в минуту рядом с
  итогами дня; есть, только если задан владелец токена Shortcut (`getApplePaySilence()`, иначе `undefined`). Правило —
  `domain/applePaySilence.ts` (`applePaySilenceSince`, `APPLE_PAY_SILENCE_RULES`, кто получает — `applePaySilenceOwner`),
  записи читает через порт `ApplePayPayments` (дни с записью Apple Pay из `getByUserIdAndDateRange`). Строка в
  `notifications_log`: `kind = 'apple_pay_silence'`, период — день последней оплаты перед тишиной. Цикл попытки — тот
  же `noticeAttempts.ts`, последний день — `lastDayToSend` (следующий день, как у цели). До времени итогов, с 08:00
  (`isCatchUpTime`), только `takeOpen` не ушедшей заметки, после — `claimOrTake` (#458); общий `noticeAttempts.ts` не
  менялся.
- `AppSignatureNotifier` (#450) — свой планировщик напоминания о подписи iOS-сборки, раз в минуту рядом с итогами дня;
  есть, только если задан владелец токена Shortcut (`getAppSignature()`, иначе `undefined`). Правило —
  `domain/appSignatureReminder.ts` (`appSignatureReminderDay`, `isAppSignatureReminderDue`); дату читает из
  `UserModule.listAppSignatures`. Строка в `notifications_log`: `kind = 'app_signature'`, период — конец подписи
  (ISO 8601). Цикл попытки — `noticeAttempts.ts`, последний день — день напоминания; пропущенный день — строка
  `failed` на следующий (`closeOverdue`, как FT-173), только за вчера — за более долгий простой следа нет (#460).
  Рисует и отправляет бот: `formatters/appSignatureMessage.ts`, `handlers/appSignatureHandlers.ts`.
- `SqliteNotificationLogRepository` — TypeORM, `INSERT OR IGNORE` + перечитывание (как FT-140); переходы между
  статусами — `transition` (`UPDATE … WHERE id = ? AND status = ?`, из двух тиков выигрывает один).
- Отправляет и рисует бот: `summarySender` и «Да, не было» — `src/delivery/messaging/telegram/handlers/summaryHandlers.ts`,
  тексты — `formatters/summaryMessage.ts`; напоминания, «Позже», «Отменено» и «Оставить» — `handlers/reminderHandlers.ts`
  и `formatters/reminderMessage.ts`. Планировщики запускает `startTelegramBot()`, то есть только процесс,
  который опрашивает Telegram: после ответа Telegram (`onLaunch`), с первым тиком через минуту, и останавливает,
  когда опрос падает (конфликт с другим процессом или ошибка насовсем).

---

## 10. ExportModule

**Файл:** [`src/modules/export/exportModule.ts`](../../../src/modules/export/exportModule.ts)

### Назначение
«Скачать все записи» в «Ещё» (FT-126): один файл `kapelka-<сегодня>.csv` со всеми неудалёнными и неархивными
записями и неудалёнными перемещениями пользователя. В браузере его отдаёт `GET /api/export`, в Telegram
`POST /api/export/chat` отправляет его в личный чат с ботом. Формат — `docs/pastel/api.md`, «Выгрузка всех записей».

### Состав
- Домен — `recordsCsv.ts`: строки файла (перевод и обмен — две строки, «откуда» и «куда»), `;`, десятичная запятая,
  UTF-8 с BOM; `exportPorts.ts`: порты `ExportSources` (записи, перемещения, счета) и `ChatFileSender`, ошибка
  `ChatClosedError` (`422 BOT_CHAT_CLOSED`).
- `BuildRecordsFileUseCase` — файл; `SendRecordsToChatUseCase` — отправка, по одной на пользователя за раз: второй
  запрос, пока файл в пути, — `409`, второй файл не уходит. Без записей файл не отправляется.
- `TelegramChatFileSender` — `sendDocument` через Bot API (`Telegram` из telegraf, не опрашивающий бот), подпись
  «205 записей на 14 октября — …»; 403 и «chat not found» — `ChatClosedError`. Создаётся, если задан
  `TG_BOT_API_KEY`; без него `POST /api/export/chat` отвечает `502`, скачивание работает.
- Чат — Telegram id из авторизации (`currentTelegramId`), пользователь — `currentUserId`.

---

## 11. AuthModule

**Файл:** [`src/modules/auth/authModule.ts`](../../../src/modules/auth/authModule.ts)

### Назначение
Вход в браузере по прямой ссылке (FT-128, решение Д4: гостевого режима больше нет). Kapelka живёт в Telegram, пароля
нет: «Войти через Telegram» даёт одноразовую ссылку на бота, бот спрашивает «Подтвердить» или «Это не я», страница
ждёт и открывается сама. Подтверждённый вход становится сессией браузера. Mini App по-прежнему входит initData.
Маршруты — `docs/pastel/api.md`, «Вход в браузере через бота».

### Состав
- Домен — `webLogin.ts`: статусы входа (`pending` → `confirmed` / `rejected` / `cancelled`, `confirmed` → `active` →
  `signed_out`), что видит ждущая страница (`webLoginState`), срок ссылки 5 минут и сессии 30 дней, подпись
  устройства «Chrome · Windows» (`deviceLabel`); `authPorts.ts`: порты `SecretGenerator`, `BotUsernameSource`, ошибки
  `LOGIN_NOT_CONFIRMED` (409), `NOT_SIGNED_IN` (401), `LOGIN_UNAVAILABLE` (503).
- Use cases (`application/webLogin.ts`): `StartWebLogin`, `GetWebLoginStatus`, `CancelWebLogin`, `OpenWebSession`,
  `GetWebSession`, `CloseWebSession` — для браузера; `OpenLoginInBot`, `AnswerLogin` — для бота. Смена статуса —
  условным `UPDATE … WHERE status = …` (`updateIf`): два ответа или ответ и отмена не выигрывают оба.
- `SqliteLoginTokenRepository` — TypeORM, таблица `login_tokens` (миграция `LoginTokens1762100000000`). Секреты
  ожидания и сессии хранятся только хешами SHA-256; код ссылки — как есть (по нему ответить можно только из Telegram).
  `StartWebLogin` перед новой ссылкой удаляет входы, закончившиеся больше 7 дней назад (`deleteEndedBefore`,
  `LOGIN_ROW_KEEP_MS`; у сессии — по её 30-дневному сроку).
- `ConfiguredBotUsername` — `TG_BOT_USERNAME`, иначе `getMe` бота (запоминается).
- Delivery: `webSessionMiddleware.ts` читает cookie `daftar_session` до всех маршрутов и кладёт пользователя в
  `req.webSession`; `requireAuth` и общий лимит запросов (`signedInTelegramId`) принимают его, когда
  нет заголовка `Authorization`. Бот: `/start login_<token>` — `commandHandlers.ts`, кнопки —
  `handlers/loginHandlers.ts`, тексты — `formatters/loginMessage.ts`.

---

## 12. AuditModule

**Файл:** [`src/modules/audit/auditModule.ts`](../../../src/modules/audit/auditModule.ts)

### Назначение
Ревизия трат раз в месяц и цели после неё (design-system «Ревизия трат»). Правила кандидатов — FT-130, хранение,
решения, цели и маршруты — FT-131, экраны — FT-132, напоминания в боте — FT-133. Маршруты — `docs/pastel/api.md`,
«Ревизия трат и цели».

### Состав
- Домен — `auditRules.ts`, `subscriptionCatalog.ts`, `auditText.ts` (FT-130): кандидаты месяца по 4 правилам из гибких
  категорий, группы трат под разными заметками, причины словами с числами, каталог подписок константой.
- Домен — `audit.ts` (FT-131): ревизия и её кандидаты с решениями (`AuditItem`), цель решения (`goalOf`), итог-план
  (`auditSummary`), кандидаты новой ревизии (`openAuditItems`: неразобранное прошлого месяца один раз, «Нужно» — пока
  не вырастет в `AUDIT_DECISION_RULES.needAgainRatio` раза, отменённая подписка — пока её не спишут снова); `goal.ts` —
  цель, лимит до конца месяца пропорционально оставшимся дням, сравнение с теми же днями прошлого месяца, следующее
  списание подписки; `goalMath.ts` — округление до тысячи; `auditSources.ts`, `auditRepository.ts` — порты.
- Use cases: `GetCurrentAuditUseCase` (открывает ревизию прошлого месяца при первом запросе или говорит, когда будет
  первая; до первой отметки или «Готово» находит кандидатов заново при каждом чтении — `refoundAuditItems` сохраняет
  `id` той же траты, FT-142), `DecideAuditCandidateUseCase`, `FinishAuditUseCase` (обе замораживают состав),
  `ListGoalsUseCase`, `UpdateGoalUseCase`; для бота (FT-133) — `ListGoalRemindersUseCase` (цели «Вдвое меньше» сегодня и
  подписки, чей день «Напомнить» — сегодня) и `KeepSubscriptionUseCase` («Оставить»: решение в ревизии цели становится
  «Нужно», цель уходит — и в закрытой ревизии); `AuditGoalSync` — цели следуют за решениями, по очереди на ревизию, с
  перечитыванием решения перед созданием цели (FT-142); `AuditReader` — «сегодня» по Ташкенту (или переданное, для бота
  FT-133), расходы как в итогах FT-103, ответы API.
- `SqliteAuditRepository` — `audits` (миграции `AuditsGoals1762200000000`, `AuditFrozen1762300000000`): кандидаты JSON,
  `frozen`, `INSERT OR IGNORE` на (пользователь, месяц), запись только поверх прочитанной `version` — use case
  перечитывает и повторяет, так что два нажатия сразу не теряют отметку. `SqliteGoalRepository` — `goals`, одна цель на
  кандидата ревизии.

---

## 13. SyncModule

**Файл:** [`src/modules/sync/syncModule.ts`](../../../src/modules/sync/syncModule.ts)

### Назначение
Копия данных на iOS для работы без связи (#455, сервер — #480). Договор —
[`ios-offline-sync.md`](../07-data-flow/ios-offline-sync.md), маршрут — `docs/pastel/api.md`, «Синхронизация iOS».

### Состав
- Схема (миграция `SyncSeq1762900000000`): `sync_seq` у `transactions`, `accounts`, `account_moves`, `categories`;
  `sync_counter` (`seq`, `purged_seq`, `epoch`), `sync_tombstones`; 12 триггеров (`syncTriggers.ts` в
  `shared/infrastructure/database/`) дают номер любой записи в эти таблицы. Без любого из них сервер не стартует
  (`initializeDatabase`).
- Домен — `syncChanges.ts` (страница изменений, `needsReset`), `syncStore.ts` (порты `SyncStore`, `SyncSnapshot`,
  `SyncPreparation`).
- `GetSyncChangesUseCase`: проверка `since`/`epoch`/`limit`, подготовка через основное соединение (`listForUser` счетов
  и категорий — создают недостающее), затем один снимок: счётчик, страница, настройки, курс, на последней странице —
  `checks` по `summarizeAccounts` (та же формула, что `AccountBook.summary`) и `PeriodTotalsService`; длительность
  снимка — в лог, `warn` дольше 1 с.
- `SqliteSyncStore` — над `SyncReadDataSource` (`OPEN_READONLY`, открывается в `initializeDatabases` после основного):
  каждый снимок — `BEGIN`…`COMMIT`, по одному за раз; строки — отображения репозиториев (`transactionFromEntity`,
  `accountFromEntity`, `moveFromEntity`, `categoryFromEntity`).
- `syncCounter.ts`: чтение счётчика, `purgeOldTombstones` (при старте, в `src/index.ts`), `startNewEpoch`;
  `newEpochCommand.ts` — `npm run sync:new-epoch`.
- Правка с `expected` живёт в TransactionModule (`editGroups.ts`, `UpdateTransactionUseCase.executeChecked`).

---

## 14. StatementImportModule

**Файл:** [`src/modules/statementImport/statementImportModule.ts`](../../../src/modules/statementImport/statementImportModule.ts)

### Назначение
Сверка по выписке (#449), шаг 1 — разбор файлов (#624). Форматы и нормализация —
[`statement-import.md`](../07-data-flow/statement-import.md).

### Состав
- Домен: `statementOperation.ts` — общий тип операции `StatementOperation` и его поля (`StatementSource`,
  `StatementDirection`, `StatementOperationKind`), его читают #625 и #626; `workbook.ts` — книга, сведённая к листам и
  ячейкам, и порт `WorkbookReader`; `tbcStatement.ts`, `paymeStatement.ts` — разбор листов; `parseStatementWorkbook.ts` —
  формат по содержимому; `operationIds.ts` — `externalId`; `statementCells.ts` — суммы, время, колонки, карта.
- `ParseStatementUseCase` — читает, узнаёт, разбирает; в лог — только счётчики (#269).
- `XlsxWorkbookReader` (`zipArchive.ts`, `spreadsheetXml.ts`) — xlsx без библиотек: zip через `zlib`, XML — поиском
  элементов вперёд за линейное время; распаковка — 50 МБ на весь файл, каждая часть один раз; листы читаются лениво
  (разбирается только узнанный); не больше 500 000 ячеек и колонки не дальше `XFD`.
- `statementController.ts` — `POST /api/statements/parse`: `requireAuth` до чтения тела, `express.raw` до 5 МБ только на
  этом маршруте; пользователь не создаётся и не ищется — база не меняется.
- Сверка (#625): `reviewStatement.ts` (домен) раскладывает операции по группам, `operationMatching.ts` — окно времени и
  выбор ближайшей записи, `categoryGuessing.ts` — категория новой траты, `reviewRequest.ts` — проверка тела,
  `reviewSources.ts` — порт `StatementReviewSources`; что записала прошлая загрузка, сверка читает из журнала
  `StatementImportLedger` (#626, `getImportLedger()`). `ReviewStatementUseCase` проверяет, что счета карт — пользователя (иначе `404`), в лог — только
  размеры групп. `statementReviewController.ts` — `POST /api/statements/review`: вход до чтения тела, JSON до 2 МБ только
  на этом маршруте (общий разбор JSON в `expressServer.ts` пропускает этот путь, как и `/commit`).
- Запись (#626): `statementCommit.ts` — тело `commit` и `clientId` записи `stmt-…`; `statementLedger.ts` — порт
  `StatementImportLedger.findImported(userId, externalIds)` (`SqliteStatementImportLedger`, соединение приложения);
  `statementCommitStore.ts` — порты `StatementCommitStore` и `StatementCommitSources`; `CommitStatementUseCase` проверяет
  всё до записи; `SqliteStatementCommitStore` пишет в одной транзакции SQLite на своём соединении
  (`createWriteDataSource`, открывается при первой записи). `POST /api/statements/commit` — вход, затем свой JSON до 2 МБ
  (общий парсер API пропускает этот путь), затем пользователь; операция, записанная раньше иначе, — `409`
  (`statementCommitErrors.ts`); записи и перемещения хранят момент банка как `createdAt` (правило дня открытия, FT-163).
- Чек банка (#629): `domain/receipts/` — правило на банк (`paymeReceipt.ts`, `uzumReceipt.ts`, `alifReceipt.ts`, общий
  интерфейс `receiptRule.ts`), чтение подписей и значений текста (`receiptDocument.ts`) и сборка операций
  (`parseReceipt.ts`, `RECEIPT_RULES`); `ParseReceiptUseCase` — `POST /api/statements/receipt`: текст чека, который прочёл
  телефон, — операции выписки с `source: receipt`; ничего не пишет. Сверка и запись — те же `review` и `commit`; запись
  чека получает `source: receipt`.

---

## Backend-дашборд — удалён (#205)

До #205 Express-слой собирал в `createDashboardRouter()` сервис `DashboardService` (сводка, insights, «Financial
Health Score») и `AlertService` из `AnalyticsService` и `BudgetService`; insights, weekly и health score стояли за
`requirePremium`. Модулем дашборд не был. Главная «Пастели» его не читала (FT-111), webapp перестал читать с FT-121, бот —
никогда, поэтому `GET /api/dashboard/*` удалён целиком и отвечает `404` (`tests/deadDashboardRoutes.test.ts`).

---

## Архив записей и старая аналитика — удалены (#273)

Архив записей (`POST /api/transactions/:id/archive`, `/:id/unarchive`, `/archive/batch`, `/archive/all/:userId`,
`GET /archived/user/:userId`) и старая аналитика `GET /api/transactions/analytics/{summary,categories,trends,patterns,
top-categories}/:userId` удалены вместе с use case архива, `AnalyticsService`, методами репозитория `archive`,
`unarchive`, `archiveMultiple`, `archiveAllByUserId`, `findArchivedByUserId` и `getAll()`. Их не вызывали ни webapp, ни
iOS, ни бот: удаление мягкое с FT-105, экран аналитики читает `/api/analytics` с FT-120. Маршруты отвечают `404`
(`tests/deadTransactionRoutes.test.ts`).

`GET /api/transactions/user/:userId` — все записи пользователя разом — удалён в #289 вместе с
`GetUserTransactionsUseCase`: его читал только `useTransactions` Mini App, которого не вызывал ни один экран «Пастели».
Тоже отвечает `404`.

Колонка `isArchived` и фильтр в чтениях остались: запись, заархивированная раньше, скрыта везде — на главной, в истории
и поиске, в итогах, остатках, аналитике, выгрузке и итогах бота, по id — `404`: `GET`, `PUT`, `DELETE` и `POST …/restore`, удалённая
она или нет (#353; решение Д7,
`tests/archivedRecords.test.ts`). `isArchived` больше никто не ставит; вернуть такие записи — правка настоящих данных.

---

## Бюджеты — удалены (#264)

`BudgetModule` (`src/modules/budget/`: создание, правка, удаление, сводки и `spent` по записям периода) ушёл из
интерфейса с решением Д2 и с тех пор не читался: ни бот, ни webapp, ни итоги, аналитика, ревизия и цели. По решению
2026-11-04 модуль, маршруты `/api/budgets/*` и экраны webapp удалены; маршруты отвечают `404`
(`tests/deadBudgetRoutes.test.ts`). Таблица `budgets` и её строки остаются: entity
`src/shared/infrastructure/database/entities/Budget.ts` держится только ради проверки схемы, а удалить таблицу —
правка настоящих данных, только по отдельному «да».

---

## Долги — удалены (#265, #266)

Долги ушли из интерфейса с решением Д2, разбор фразы их больше не создаёт: пункт ИИ с `intent: "debt"` пишется расходом
в «Другое». По решению 2026-11-04 удалены маршруты `/api/debts*` (отвечают `404`, `tests/deadDebtRoutes.test.ts`),
`GetDebts`, `UpdateDebt`, `DeleteDebt`, `PayDebt`, контроллер, чтение и платежи репозитория, лимит активных долгов в
подписке, строки о долгах в `/premium` бота, экраны, сущность и типы долгов в webapp.

Записи, которые когда-то создал долг или платёж по нему (`isDebtRelated`, `relatedDebtId`, `semanticType: debt`,
старая категория `debt`), — обычные записи: читаются, правятся, удаляются и возвращаются как все
(`tests/debtLinkedRecords.test.ts`). В итогах они вне доходов и расходов по `semanticType: debt`, как раньше. Колонки
связи `SqliteTransactionRepository` не читает (так и на `main`), поэтому ветка `isDebtRelated` в `periodTotals.ts` для
записей из базы не срабатывает: запись со связью, но с `semanticType: expense` (до FT-072), считается расходом. Таблицы `debts` и `debt_payments`,
их entity и строки остаются, миграции нет.

**#266 (2026-12-07).** Убран остаток: `src/modules/debt/` целиком, запись долга в пути разбора
(`writeParsedRecords`, `ParsedDebt`, `DetectedDebt`), ответ бота о долге (`sendDebtResponse`, `RU.debt`), причина
`debt_detected` и `debtKeys` в webapp. Пункт ИИ с `intent: "debt"` пишется расходом в «Другое» со своей датой и
валютой (`debtAsExpense`). Поле `debts` в ответе `POST /api/quick-capture` осталось всегда пустым — для старых
закэшированных сборок Mini App. Таблицы и entity долгов остаются (удалить — только по «да» Шукура).

---

## Module Creation в appModules.ts

**Файл:** [`src/appModules.ts`](../../../src/appModules.ts)

```typescript
export function createModules() {
  // 1. Core модули без зависимости от subscription
  const categoryModule = CategoryModule.create();
  const transactionModule = TransactionModule.create();
  transactionModule.setCategoryResolver(categoryModule.getCatalog()); // FT-099
  transactionModule.setCategoryLessons(transactionLearning); // FT-184
  const userModule = UserModule.create();

  // 2. SubscriptionModule с repositories; выдача premium — только существующему пользователю (#230)
  const grantTargets = { exists: (userId: string) => userModule.exists(userId) };
  const subscriptionModule = new SubscriptionModule(subscriptionRepository, usageLimitRepository, grantTargets, {
    freeLimitsEnabled: AppConfig.FREE_LIMITS_ENABLED,
  });

  // 3. Обратная связь: транзакциям нужен subscription для декремента при удалении
  transactionModule.setSubscriptionDependencies(subscriptionModule, userModule);

  // 4. Модули, которым нужны категории
  const voiceModule = new VoiceProcessingModule(openAIService, transactionModule, categoryModule.getCatalog(), transactionLearning);
  const quickCaptureModule = QuickCaptureModule.create(voiceModule);

  // 5. Сообщения бота о записях (FT-122)
  const botMessageModule = BotMessageModule.create();

  // 6. Итоги дня, /today и /month (FT-124), напоминания после ревизии (FT-133) — после auditModule
  const notificationModule = NotificationModule.create(transactionModule, userModule, auditModule);

  // 7. Копия iOS (#480): до снимка — списки, которые создают «Карту» и стартовые категории
  const syncModule = SyncModule.create({ accounts: accountModule.getBook(), categories: categoryModule.getCatalog() });

  // 8. Выписки банка (#624): только разбор файла, без зависимостей
  const statementImportModule = StatementImportModule.create();

  return { categoryModule, transactionModule, voiceModule, quickCaptureModule,
    userModule, subscriptionModule, botMessageModule, notificationModule, syncModule, statementImportModule };
}
```

`src/index.ts` до `createModules()` открывает обе базы — `initializeDatabases()`: основное соединение с миграциями и
проверкой триггеров, затем соединение синхронизации только для чтения; после — `syncModule.purgeOldTombstones()`.

**Порядок важен:**
1. Сначала создаются модули без зависимости от subscription; категории подключаются к транзакциям сразу
2. Затем `SubscriptionModule`, после чего `transactionModule.setSubscriptionDependencies()` замыкает обратную связь
3. Затем модули, которым нужны уже готовые модули (`VoiceProcessingModule`)

---

## Dependency Injection Pattern

### Constructor Injection

Каждый модуль получает зависимости через конструктор:

```typescript
class AuditModule {
  constructor(dependencies: AuditModuleDependencies) {
    const { audits, goals, sources } = dependencies; // репозитории + порт AuditSources
    const reader = new AuditReader(sources, goals, dependencies.now ?? (() => new Date()));
    this.getCurrent = new GetCurrentAuditUseCase(audits, goals, sources, reader);
  }

  static create(sources: AuditSources): AuditModule {
    return new AuditModule({
      audits: RepositoryFactory.createAuditRepository(),
      goals: RepositoryFactory.createGoalRepository(),
      sources,
    });
  }
}
```

### Benefits
✅ **Explicit Dependencies** - видно, от чего зависит модуль
✅ **Testability** - легко мокировать зависимости в тестах
✅ **Flexibility** - можно передать любую реализацию
✅ **Compile-time Safety** - TypeScript проверяет типы

---

## Module Interface Pattern

Каждый модуль предоставляет getter-методы для доступа к use cases:

```typescript
class TransactionModule {
  getCreateTransactionUseCase() { return this.createTransactionUseCase; }
  getPeriodTotalsService() { return this.periodTotals; }
  getRepository() { return this.repository; }
}
```

**Почему не публичные свойства?**
- Инкапсуляция внутренней структуры
- Возможность добавить логику (например, lazy initialization)
- Явный API модуля

---

## Repository Factory

**Файл:** [`src/shared/infrastructure/database/repositoryFactory.ts`](../../../src/shared/infrastructure/database/repositoryFactory.ts)

```typescript
// Один путь к базе — TypeORM (FT-090); фабрика остаётся единственным местом создания репозиториев
class RepositoryFactory {
  static createTransactionRepository(): TransactionRepository {
    return new SqliteTransactionRepository();
  }

  static createAuditRepository(): AuditRepository {
    return new SqliteAuditRepository();
  }
}
```

**Преимущества:**
- Централизованный выбор реализации
- Легко добавить новую БД (например, MongoDB)
- Модули не зависят от конкретной БД

---

## См. также

- [Overview](overview.md) - Clean Architecture layers
- [Patterns](patterns.md) - Design patterns в проекте
- [Development Guide](../08-development/adding-features.md) - Как добавить новый модуль
