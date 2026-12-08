# Finance Tracker Backend - Knowledge Base

Структурированная база знаний для эффективной работы над проектом.

## Обзор проекта

Finance Tracker Backend — это backend система для управления личными финансами, построенная по принципам **Clean Architecture**. Проект поддерживает REST API для веб-клиентов и Telegram Bot для голосового ввода транзакций.

### Tech Stack

- **Backend**: Node.js, TypeScript, Express
- **Database**: SQLite (TypeORM), схема — миграциями; путь Supabase убран в FT-090
- **AI**: OpenAI (`gpt-transcribe` для транскрипции, `gpt-6-luna` для парсинга; модели — `WHISPER_MODEL` и `OPENAI_MODEL`)
- **Bot**: Telegraf (Telegram Bot Framework)
- **Frontend**: React + Vite
- **Development**: ts-node-dev, Jest

### Ключевые возможности

- 🎤 Voice-to-Transaction через Telegram Bot
- 💰 Transaction Management с CRUD операциями
- 📈 Аналитика месяца по категориям (`/api/analytics`, FT-120)
- 🤖 Machine Learning для улучшения категоризации
- 💻 Web Interface (React SPA)

---

## Навигация по документации

### 🏗️ [Architecture](01-architecture/)

Как устроена система, модули, паттерны проектирования:

- [**Overview**](01-architecture/overview.md) - Clean Architecture layers, dependency flow
- [**Modules**](01-architecture/modules.md) - 15 модулей системы, их зависимости; «Кратко: все модули» — сводка
- [**Principles**](01-architecture/principles.md) - архитектурные решения и принципы (MUST FOLLOW): один источник правды, id vs имена, нормализация на входе, категории
- [**Project Structure**](01-architecture/project-structure.md) - где что лежит, статика, точки интеграции
- [**Patterns**](01-architecture/patterns.md) - Repository, DI, Factory, Use Case, Result Pattern
- [**Runtime / Process Mode**](01-architecture/runtime-process-mode.md) - API/Bot/Worker process-mode decision
- [**API / Domain Consistency Audit**](01-architecture/api-domain-consistency-audit.md) - FT-018 controller/use-case/API contract audit
- [**Auth / User Resolution Boundary Matrix**](01-architecture/auth-user-resolution-boundary-matrix.md) - FT-024 auth/ownership boundaries
- [**Transaction / Debt Relationship Audit**](01-architecture/transaction-debt-relationship-audit.md) - FT-021, архив: долги удалены в #265
- [**DTO / Schema Validation Consistency Audit**](01-architecture/dto-schema-validation-audit.md) - FT-023 validation layering policy

### 🔄 [Data Flow](07-data-flow/)

Как данные движутся через систему:

- [**Voice → Transaction**](07-data-flow/voice-to-transaction.md) - Обработка голосового ввода
- [**API Lifecycle**](07-data-flow/api-lifecycle.md) - HTTP request → response flow
- [**iOS без интернета: синхронизация**](07-data-flow/ios-offline-sync.md) - договор телефон ↔ сервер: копия на телефоне, `GET /api/sync`, очередь правок, конфликты, остатки (#470)

### 🛠️ [Development Guide](08-development/)

Как работать с проектом:

- [**Quick Start**](08-development/quick-start.md) - Запуск проекта, environment setup
- [**Commands**](08-development/commands.md) - все npm-команды и скрипты
- [**Environment**](08-development/environment.md) - переменные окружения и правила env-файлов
- [**Logging**](08-development/logging.md) - Winston, категории, что никогда не попадает в лог (#269)
- [**Project State**](08-development/project-state.md) - режим работы, история вех, правила quick capture
- [**Documentation Rules**](08-development/documentation-rules.md) - когда и что обновлять в документации
- [**Adding Features**](08-development/adding-features.md) - Как добавлять use cases, endpoints, модули
- [**Database Guide**](08-development/database-guide.md) - SQLite через TypeORM, миграции
- [**Troubleshooting**](08-development/troubleshooting.md) - Частые проблемы и решения
- [**Server**](08-development/server.md) - Живой экземпляр в облаке (Hostinger VPS + Tailscale, #453): автодеплой с откатом, `ops.yml`, `health.yml`, бэкап restic
- [**Live Instance**](08-development/live-instance.md) - Живой экземпляр на ПК (WSL, systemd, `tailscale serve`): установка, обновление, откат, логи (FT-156), ночной бэкап и восстановление (FT-157)
- [**Mini App в Telegram**](08-development/telegram-mini-app-settings.md) - «Настройки» и «На экран Домой» в коде, экран загрузки в BotFather (#836)
- [**Capture Phrase Set**](08-development/capture-phrase-set.md) - Набор типичных фраз для проверки разбора: офлайн-тест в `verify` и `npm run eval:capture` с настоящей моделью (#307)
- [**Test Logging & Contract Cleanup**](08-development/test-logging-and-contract-cleanup.md) - FT-017 findings and cleanup plan
- [**Task Workflow**](08-development/task-workflow.md) - задачи на доске GitHub Issues + Project (FT-049)
- [**API Route Coverage Matrix**](08-development/api-route-coverage-matrix.md) - FT-022 route coverage audit

---

## Критичные файлы проекта

### Application Entry Points
- [`src/index.ts:1`](../../src/index.ts) - Главная точка входа приложения
- [`src/appModules.ts`](../../src/appModules.ts) - `createModules()`: создание и композиция модулей

### Module Structure
- [`src/modules/transaction/transactionModule.ts`](../../src/modules/transaction/transactionModule.ts) - Transaction Module
- [`src/modules/voiceProcessing/voiceProcessingModule.ts`](../../src/modules/voiceProcessing/voiceProcessingModule.ts) - Voice Processing Module
- [`src/modules/subscription/subscriptionModule.ts`](../../src/modules/subscription/subscriptionModule.ts) - Subscription Module
- [`src/modules/user/userModule.ts`](../../src/modules/user/userModule.ts) - User Module

### Infrastructure
- [`src/shared/infrastructure/database/repositoryFactory.ts`](../../src/shared/infrastructure/database/repositoryFactory.ts) - Repository Factory (SQLite)
- [`src/shared/infrastructure/database/database.config.ts`](../../src/shared/infrastructure/database/database.config.ts) - Database configuration
- [`src/shared/infrastructure/config/appConfig.ts`](../../src/shared/infrastructure/config/appConfig.ts) - Environment configuration

### Delivery Layer
- [`src/delivery/web/express/expressServer.ts`](../../src/delivery/web/express/expressServer.ts) - REST API Server
- [`src/delivery/messaging/telegram/telegramBot.ts`](../../src/delivery/messaging/telegram/telegramBot.ts) - Telegram Bot

---

## Быстрые команды

```bash
# Разработка (full-stack с hot reload)
npm run dev:full

# Backend only
npm run dev

# Production build
npm run build
npm run serve

# Tests
npm test
```

---

## Архитектурные решения

### Почему Clean Architecture?
- **Testability** - легко тестировать бизнес-логику изолированно
- **Maintainability** - изменения в одном слое не влияют на другие
- **Flexibility** - легко менять технологии (например, базу данных)
- **Scalability** - модульная структура позволяет расти постепенно

### Почему одна база?
- **Один путь** - SQLite через TypeORM; репозитории `supabase-js` убраны в FT-090 (решение Д6), каждая таблица пишется один раз
- **Миграции, а не synchronize** - схема меняется миграциями после бэкапа в `data/backups/`
- **Postgres позже** - если понадобится, это другой TypeORM `DataSource` за теми же репозиториями

### Machine Learning System
- Система обучается на пользовательских исправлениях
- Улучшает категоризацию и распознавание мерчантов
- Хранит seed-паттерны в `data/patterns.seed.json`, а runtime-паттерны пишет в ignored `data/patterns.json`

---

## Module Dependencies

```
TransactionModule (independent)
    ↑
    └─── VoiceProcessingModule (использует CreateTransactionUseCase)

UserModule — независимый модуль
SubscriptionModule — использует UserModule на уровне контроллера (telegram_id → UUID)

Backend-дашборда (/api/dashboard, DashboardService) нет с #205, бюджетов (BudgetModule, /api/budgets) — с #264
```

Полная схема с 13 модулями и mermaid-диаграммой — в [Modules](01-architecture/modules.md).

---

## Дополнительные ресурсы

### Существующая документация
- [PROJECT_DOCUMENTATION.md](../archive/PROJECT_DOCUMENTATION.md) - исторический снимок технической документации
- [CLAUDE.md](../../CLAUDE.md) - Команды разработки для Claude Code
- [USER_GUIDE.md](../../USER_GUIDE.md) - что умеют бот, Mini App и iPhone — для пользователя

### External Resources
- [Clean Architecture](https://blog.cleancoder.com/uncle-bob/2012/08/13/the-clean-architecture.html) - Principles by Uncle Bob
- [TypeORM Docs](https://typeorm.io/) - Database ORM
- [OpenAI API](https://platform.openai.com/docs/api-reference) - AI integration

---

## Расширение документации

Текущая база знаний сфокусирована на Architecture, Data Flow и Development Guide.

**Будущие разделы** (по необходимости):
- `02-domain-models/` - Подробные описания entities
- `03-use-cases/` - Детали каждого use case
- `04-infrastructure/` - Repository implementations, external services
- `05-api-specifications/` - Полная API документация
- `06-integrations/` - Telegram, OpenAI, Frontend hooks

---

**Последнее обновление**: 2026-11-16
