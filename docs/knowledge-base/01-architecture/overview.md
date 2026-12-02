# Architecture Overview

Проект построен по принципам **Clean Architecture** с четким разделением на слои и зависимостями, направленными внутрь к domain layer.

## Clean Architecture Layers

Система организована в 4 слоя, каждый с определенной ответственностью:

### 1. **Domain Layer** (Ядро системы)
Бизнес-логика и правила, независимые от внешних технологий.

**Содержит:**
- Entities (Transaction, Account)
- Repository Interfaces (абстракции доступа к данным)
- Value Objects (Result, CreateTransactionData)
- Domain Services (бизнес-правила)

**Зависимости:** НЕТ внешних зависимостей

**Файлы:** `src/modules/*/domain/`

### 2. **Application Layer** (Use Cases)
Оркестрация бизнес-логики, реализация сценариев использования.

**Содержит:**
- Use Cases (CreateTransactionUseCase, GetCurrentAuditUseCase)
- Application Services (PeriodTotalsService)
- DTOs (Data Transfer Objects)

**Зависимости:** Domain Layer

**Файлы:** `src/modules/*/application/`

### 3. **Infrastructure Layer** (Внешние сервисы)
Реализация технических деталей и интеграций с внешним миром.

**Содержит:**
- Repository Implementations (SqliteTransactionRepository, SqliteAccountRepository)
- External Services (OpenAITranscriptionService)
- Database Configuration (database.config.ts, migrations/)
- File System Operations

**Зависимости:** Domain Layer (через интерфейсы)

**Файлы:** `src/modules/*/infrastructure/`, `src/shared/infrastructure/`

### 4. **Presentation Layer** (Delivery Mechanisms)
Точки входа в систему, взаимодействие с внешними клиентами.

**Содержит:**
- Controllers (AnalyticsController, CategoryController)
- REST API Routes (Express)
- Telegram Bot Handlers
- Middleware (error handling, logging)

**Зависимости:** Application Layer (use cases)

**Файлы:** `src/modules/*/presentation/`, `src/delivery/`

## Dependency Flow

```
┌─────────────────────────────────────┐
│     Presentation Layer              │
│  (Controllers, Routes, Bot)         │
└──────────────┬──────────────────────┘
               │ зависит от
               ↓
┌─────────────────────────────────────┐
│      Application Layer              │
│  (Use Cases, Services)              │
└──────────────┬──────────────────────┘
               │ зависит от
               ↓
┌─────────────────────────────────────┐
│        Domain Layer                 │
│  (Entities, Interfaces)             │
└──────────────△──────────────────────┘
               │ реализует
               │
┌──────────────┴──────────────────────┐
│    Infrastructure Layer             │
│  (Repository Impl, External)        │
└─────────────────────────────────────┘
```

**Правило**: Зависимости всегда указывают **внутрь** (к Domain Layer)

## Модули системы

`createModules()` (`src/appModules.ts`) возвращает 13 модулей приложения:

| Модуль | Назначение | Зависимости |
|--------|------------|-------------|
| **TransactionModule** | CRUD операций транзакций + analytics | Независимый при создании; Subscription + User доинжектируются через `setSubscriptionDependencies()` |
| **VoiceProcessingModule** | Обработка голоса/текста | TransactionModule (CreateTransactionUseCase); остаток DebtModule до #266 |
| **UserModule** | Пользователи (telegramId → UUID) и их настройки (FT-098) | Независимый |
| **CategoryModule** | Категории пользователя (FT-099); разрешает категорию записи | Независимый; TransactionModule получает его как `CategoryResolver` |
| **QuickCaptureModule** | `POST /api/quick-capture` поверх текстового разбора | VoiceProcessingModule |
| **AccountModule** | Счета и остатки (FT-101); счёт новой записи | Независимый; TransactionModule получает его как `AccountResolver` |
| **FxModule** | Курс доллара (FT-102): ЦБ и свой | AccountModule получает его как `EffectiveRateProvider`; свой курс — в настройках UserModule |
| **SubscriptionModule** | Free/Premium подписки, лимиты, Telegram Stars | UserModule (на уровне контроллера) |
| **BotMessageModule** | Сообщения бота о записях (FT-122): связь «сообщение → записи» в `bot_messages` | Независимый |
| **NotificationModule** | Уведомления бота: итоги дня в выбранное время, `/today` и `/month` (FT-124); напоминания о целях, подписках и ревизии (FT-133); «Два дня нет оплат Apple Pay» владельцу токена Shortcut (#451) и напоминание накануне конца подписи iOS-сборки (#450); что отправлено — в `notifications_log` | TransactionModule, UserModule, AuditModule |
| **ExportModule** | «Скачать все записи» (FT-126): CSV записей и переводов | TransactionModule, AccountModule (через `ExportSources`) |
| **AuthModule** | Вход в webapp через бота (FT-128): одноразовая ссылка, cookie сессии | Независимый |
| **AuditModule** | Ревизия трат и цели (FT-130, FT-131) | TransactionModule, CategoryModule (через `AuditSources`) |

**Backend-дашборда нет (#205).** `GET /api/dashboard/*` с `DashboardService`, `AlertService` и платными insights удалён: его никто не вызывал. Главная читает свои маршруты (FT-111), аналитика — `/api/analytics` (FT-120).

**Бюджетов нет (#264).** `BudgetModule` и `/api/budgets/*` удалены по решению 2026-11-04; таблица `budgets` с её строками осталась.

**Долгов нет вне пути записи (#265).** `/api/debts*`, их use cases, лимит активных долгов и экраны webapp удалены по
решению 2026-11-04; таблицы `debts` и `debt_payments` с их строками остались, записи с прежней связью с долгом —
обычные. Путь записи держит `DebtModule` с одним `CreateDebtUseCase` до #266 — [Modules](modules.md), «Долги».

Подробнее: [Modules](modules.md)

## Принципы архитектуры

### 1. **Dependency Inversion Principle (DIP)**
- High-level modules не зависят от low-level modules
- Оба зависят от абстракций (interfaces)
- Пример: Use Case зависит от `TransactionRepository` interface, а не от конкретной реализации

### 2. **Single Responsibility Principle (SRP)**
- Каждый Use Case отвечает за одну бизнес-операцию
- Каждый Repository отвечает только за доступ к данным одной entity

### 3. **Interface Segregation Principle (ISP)**
- Маленькие, специализированные interfaces
- Клиенты не зависят от методов, которые не используют

### 4. **Open/Closed Principle**
- Легко добавить новую реализацию Repository (например, MongoDB) без изменения Use Cases
- Легко добавить новый Use Case без изменения Domain Layer

## Ключевые архитектурные решения

### Почему Clean Architecture?
✅ **Testability** - легко мокировать зависимости
✅ **Maintainability** - изменения изолированы в своих слоях
✅ **Flexibility** - легко менять технологии (БД, фреймворки)
✅ **Scalability** - модульная структура растет постепенно

### Почему модули?
✅ **Cohesion** - связанная функциональность вместе
✅ **Decoupling** - слабая связь между модулями
✅ **Reusability** - модули можно переиспользовать
✅ **Parallel Development** - команды могут работать параллельно

### Почему Repository Pattern?
✅ **Abstraction** - бизнес-логика не знает о деталях БД
✅ **Testability** - легко мокировать доступ к данным
✅ **Flexibility** - смена хранилища затрагивает только инфраструктурный слой

## Критичные файлы

### Application Bootstrap
- [`src/index.ts`](../../../src/index.ts) - Точка входа приложения
- [`src/appModules.ts`](../../../src/appModules.ts) - Создание и композиция модулей

### Infrastructure Config
- [`src/shared/infrastructure/config/appConfig.ts`](../../../src/shared/infrastructure/config/appConfig.ts) - Environment configuration
- [`src/shared/infrastructure/database/database.config.ts`](../../../src/shared/infrastructure/database/database.config.ts) - Database setup
- [`src/shared/infrastructure/database/repositoryFactory.ts`](../../../src/shared/infrastructure/database/repositoryFactory.ts) - Repository selection

### Delivery Layer
- [`src/delivery/web/express/expressServer.ts`](../../../src/delivery/web/express/expressServer.ts) - REST API
- [`src/delivery/messaging/telegram/telegramBot.ts`](../../../src/delivery/messaging/telegram/telegramBot.ts) - Telegram Bot

## См. также

- [Modules](modules.md) - Детальная информация о каждом модуле
- [Patterns](patterns.md) - Design patterns используемые в проекте
- [Data Flow](../07-data-flow/) - Как данные движутся через слои
