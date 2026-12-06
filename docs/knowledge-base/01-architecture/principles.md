# Архитектурные решения и принципы

> Перенесено из `CLAUDE.md` 2026-12-06, чтобы корневые инструкции агента грузились короче. Текст — как был там.

## Key Architectural Decisions

### Why Clean Architecture?
- **Testability** - легко мокировать зависимости и тестировать бизнес-логику изолированно
- **Maintainability** - изменения в одном слое не влияют на другие
- **Flexibility** - смена технологии затрагивает только инфраструктурный слой
- **Scalability** - модульная структура позволяет системе расти постепенно

### Why One Database Path?
- **One implementation per repository** - TypeORM over SQLite; the `supabase-js` repositories were removed in FT-090 (decision Д6), so every new table is written once
- **Migrations, not synchronize** - schema changes are TypeORM migrations applied on start after a backup to `data/backups/`; `synchronize` is off because it cannot convert types or move data
- **Postgres later** - if needed, it becomes another TypeORM `DataSource` behind the same repositories, not a second set of repositories

### Machine Learning System
- Система обучается на пользовательских исправлениях транзакций (FT-184): правка категории в Mini App (`PUT { categoryId }`) или в боте снимает прежний урок записи и учит новый — оплата Apple Pay учит свой магазин целиком (точное совпадение, с первой правки), фраза — свои слова без слов оплаты, чисел, дней, юрлиц и городов, со счётчиком на слово (один урок — категория с «?», два — уверенно); своя категория без `presetKey` не учит, «Отменить» снимает урок. Выученное общее для всех пользователей. Правила: `docs/knowledge-base/07-data-flow/voice-to-transaction.md` («Learning System Integration»)
- Улучшает категоризацию и распознавание merchant names со временем
- Loads seed patterns from `data/patterns.seed.json` and writes runtime learned patterns to ignored `data/patterns.json`
- Enhances OpenAI prompts с historical data

---

## Architectural Principles (MUST FOLLOW)

### 1. Single Source of Truth

**Принцип:** Каждый тип данных должен иметь единственное место определения.

**Примеры:**
- **Categories**: таблица `categories` — у каждого пользователя свои (FT-099). Источник — `CategoryModule`
  (`src/modules/category/`): стартовые 8 + 8 в `categoryPresets.ts`, остальное — в базе
  - Webapp читает `GET /api/categories` (`useCategories()` в `webapp/src/entities/category`), копии списка нет
  - Бот строит клавиатуры из категорий пользователя (`utils/userCategories.ts`)
  - Промпт ИИ перечисляет видимые категории пользователя (`buildCategoryPrompt`)
  - `src/shared/domain/entities/Category.ts` — только словарь старых 26 + 7 id и синонимов для перевода
    старых значений; новые категории туда не добавляются
- **Transactions**: Entity в `src/modules/transaction/domain/transactionEntity.ts`

**Антипаттерн:** Дублирование данных в разных файлах без синхронизации.

### 2. ID vs Display Names

**Принцип:** Хранить в базе ID, показывать пользователю локализованные имена.

| Слой | Формат | Пример |
|------|--------|--------|
| Database | id категории пользователя | `transactions.category_id = "3f1c…"` |
| API Response | id + текущее название | `{ categoryId: "3f1c…", category: "Кафе" }` |
| OpenAI Input/Output | название из списка пользователя | `category: "Кафе"` → `CategoryResolver` → id |
| UI Display | название и цвет категории | по `categoryId` из `useCategories()` |

**Конвертация:** запись получает категорию через `CategoryResolver` (id → своё название → старый id или
синоним → «Другое»); показывать — название и цвет из списка категорий пользователя.

### 3. Normalization at Input

**Принцип:** Нормализовать данные на входе в систему, не на выходе.

**Пример (категория записи):** ИИ отвечает названием категории (`openAITranscriptionService.ts` его не
переводит), а id выбирает `CreateTransactionUseCase.prepare()` через `CategoryResolver` перед записью:
```typescript
// В createTransaction.ts
const resolved = await this.categoryResolver.resolveForRecord({ userId, type, categoryId, category });
transaction.categoryId = resolved.data.id; // в базе всегда id категории пользователя
```

**Почему:** Единообразие данных в БД упрощает запросы и matching.

### 4. MVP First, Then Extend

**Принцип:** Начинать с простого решения, расширять при необходимости.

**Пример (Categories):**
- **Было (MVP)**: статические категории в коде
- **Стало (FT-099)**: категории пользователя в базе, стартовый набор 8 + 8 из дизайна

**Как применять:**
- Когда пользователь предлагает сложное решение, спросить: "Это нужно для MVP?"
- Проектировать архитектуру так, чтобы расширение было простым
- Не добавлять функционал "на будущее" без явного запроса

### 5. Ask Before Deep Dive

**Принцип:** Спрашивать пользователя перед углублением в сложные решения.

**Когда спрашивать:**
- Есть несколько подходов (простой vs сложный)
- Требование может быть избыточным для MVP
- Изменение затрагивает архитектуру

**Пример вопроса:**
> "Это можно сделать двумя способами:
> 1. Простой: статические категории в коде (15 мин)
> 2. Сложный: динамические из БД + UI для управления (2 часа)
>
> Для MVP хватит простого варианта. Какой выбираем?"

---

## Shared Entities

### Categories (FT-099, FT-100)

**Где:** `src/modules/category/` — домен (`category.ts`, `categoryPresets.ts`), `CategoryCatalog`,
`GET/POST /api/categories`, `PATCH /api/categories/:id`. Контракт — `docs/pastel/api.md`.

```typescript
interface Category {
  id: string;            // uuid
  userId: string;
  type: 'expense' | 'income';
  name: string;          // «Кафе»; уникально у пользователя в пределах типа, без учёта регистра и ё
  color: CategoryColor;  // один из 8 пастельных токенов
  isHidden: boolean;
  isOther: boolean;      // «Другое» — не скрывается
  sortOrder: number;
  presetKey: string | null; // ключ стартовой категории ('cafe'); у своих null
}
```

**Правила:**
- Запись хранит `category_id`; категорию для записи даёт `CategoryResolver` (порт модуля транзакций).
- Ввод текстом и голосом выбирает только видимые категории; нераспознанное — «Другое» того же типа.
- Выученные паттерны хранят `presetKey`, а не названия: названия у каждого пользователя свои.
- Старый словарь `src/shared/domain/entities/Category.ts` нужен только для перевода старых значений
  (старые записи, кнопки бота в старых сообщениях, синонимы — подсказки ИИ). Список в webapp удалён.
