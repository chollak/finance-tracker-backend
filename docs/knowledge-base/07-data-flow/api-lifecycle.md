# API Request Lifecycle

Полный путь HTTP запроса от клиента до ответа через Express API.

## Request Flow

```
Client (React/HTTP) → Express Server → Middleware Stack → Router → Controller → Use Case → Repository → Database
                                                                                                              ↓
Client ← HTTP Response ← Error/Success Handler ← Controller ← Use Case ← Repository ← Database
```

## Детальные этапы

### 1. Client Request

**Пример:**
```http
POST /api/transactions HTTP/1.1
Host: localhost:3000
Content-Type: application/json
Authorization: tma <initData>

{
  "type": "expense",
  "amount": 25000,
  "amountMinor": 2500000,
  "currency": "UZS",
  "accountId": "<account_uuid>",
  "categoryId": "<category_uuid>",
  "category": "Кафе",
  "description": "Кофе",
  "date": "2026-10-16",
  "userId": "<telegram_id>",
  "clientId": "<uuid>"
}
```

Так тело собирает очередь Mini App (`sendBody` в `webapp/src/entities/transaction/api/recordOutbox.ts`). Сумма —
`amountMinor` (целые минорные единицы); `amount` в сумах — прежнее поле, очередь шлёт его рядом, и пришедшие вместе
они должны совпадать (`resolveAmountMinor`, раздел 5). Категория — `categoryId`; `category` (название) — запасной путь, если id нет. `userId` — Telegram id:
сервер его только сверяет со входом (`verifyOwnership`, раздел 4), владельца записи берёт из входа. `clientId` — для
повтора без дублей (FT-106).

#### Без связи: очередь записей (FT-129)

Webapp пишет без связи: кнопки трат, ручной ввод и простой текст («такси 18к, кофе 25к», разбирается на устройстве) идут
не в запрос, а в очередь IndexedDB (Dexie, база `daftar-offline`, `shared/lib/offline`) — каждая запись со своим
`clientId` (FT-106). На главной она сразу видна с «Ждёт связи».

```mermaid
flowchart LR
  W[Кнопка трат / ручной ввод / текст] -->|нет связи| Q[(Очередь Dexie, clientId)]
  W -->|запрос без ответа 15 с| Q
  Q -->|online, старт, каждые 15 с| P[POST /api/transactions + clientId]
  P -->|201 или 200 repeated| D[Убрать из очереди, перечитать главную]
  P -->|нет ответа / 5xx / 429| Q
  P -->|4xx| X[Убрать, Toast «Не записал: … — почему»]
  Q -->|«Отменить» во время отправки| C[(cancelled: скрыта, на устройстве)]
  C -->|POST с тем же clientId| R[DELETE /api/transactions/:id, убрать]
```

«Нет связи» — событие браузера `offline`, запись без ответа или «Записывать без связи» под медленной загрузкой; любой ответ
сервера — на запись, на чтение (#429: воркер API не отвечает, значит ответ пришёл с сервера) или на `GET /api/health`
(раз в 15 с) — возвращает связь. Ответ считается
ответом сервера, если он не `5xx` или это JSON приложения: страница шлюза (туннель Cloudflare, прокси) с `502`/`503`/`504`
связь не возвращает.

Внутри Telegram `401` — отказ initData Mini App (#316): webapp ставит «Откройте Kapelka заново», и до нового открытия
очередь не отправляется — ни раз в 15 с, ни при возврате связи (#385): каждая попытка получила бы тот же `401`. Записи
ждут на устройстве как были — не удалены, не отказаны, в том же порядке — и уходят после нового открытия.

«Отменить» во время отправки скрывает запись сразу и помечает её на устройстве `cancelled` (переживает перезапуск).
Дошла — удаляется на сервере; ответа не было — следующая отправка шлёт её с тем же `clientId` (сервер отдаёт уже
записанную, удалённую или нет) и удаляет, не показывая. Записи одной фразы в списке идут в порядке фразы. Ответы чтений главной и
счетов (остатки, итоги месяца, последние записи, частые траты, категории, курс, настройки) сохраняются на устройстве и
открывают их без связи; «Выйти» их забывает (`forgetCachedResponses`).

Сервис-воркер ответы API не хранит и сам на запросы `/api/*` не отвечает (#322): у него только precache сборки и
`CacheFirst` для файлов сборки из `assets/` своего origin (с хэшем в имени; `sw.js` и чужие сайты не попадают, #429). Медленный ответ сервера приложение ждёт, а не заменяет старой копией; без связи открывается
только сохранённое выше. Чтение, которому нечего показать (история, аналитика, ревизия), без связи не ждёт на
скелете: клиент запросов (`createOfflineQueryClient`) всё равно спрашивает его, оно падает как «нет ответа» и без связи не повторяется, какой бы `retry` ни назвало само чтение, экран
говорит «Не удалось загрузить…» под строкой «Нет связи — загрузится со связью» (`ReadFailed`) и читается
сам, когда связь вернулась. Чтение, у которого есть данные, ждёт связи и показывает их. До #322 воркер держал ответы сутки в кеше
`api-cache` и отдавал их через 10 секунд без ответа сервера; этот кеш на устройствах, где приложение уже стояло,
webapp удаляет при каждом запуске (`dropLegacyApiCache` в `UserInitializer`) и при «Выйти» — вместе с его строками в
IndexedDB `workbox-expiration` (адреса старых ответов со строкой запроса, #429). После возврата связи чтение, которое
TanStack Query уже спросил заново, приложение не отменяет и не спрашивает второй раз (`cancelRefetch: false`).

---

### 2. Express Server

**Entry Point:** [`src/delivery/web/express/httpApp.ts`](../../../src/delivery/web/express/httpApp.ts) — `createHttpApp`:
API (`buildServer` из [`expressServer.ts`](../../../src/delivery/web/express/expressServer.ts)) под `/api`, webapp из
`public/webapp` на корне, любой другой путь — её `index.html`. Без `X-Powered-By`; редиректа `/webapp/*` больше нет — он
переносил остаток пути в `Location`, и `/webapp//evil.example` уводил браузер на чужой сайт (#272).

Кэш файлов webapp (#380): то, что Vite кладёт в `assets/` с хэшем в имени (`index-BLbtmfHV.js`), —
`Cache-Control: public, max-age=31536000, immutable`: новая версия — новое имя, старое можно держать навсегда. Всё
остальное — `public, max-age=0` по умолчанию express.static: `index.html`, `manifest.webmanifest`, `sw.js`
(регистрирует его сама webapp, #980), `workbox-*.js`, иконки, файл в `assets/` без хэша. После обновления телефон спрашивает `index.html` (ETag),
получает новый и по нему — только изменившиеся файлы. Файла из `assets/`, которого нет в сборке (чанк прошлой версии), —
`404` с `no-store`, а не `index.html` с 200: иначе сервис-воркер (CacheFirst для `.js`) сохранил бы HTML под именем
чанка. Остальные пути, как и раньше, — страницы webapp, её `index.html`. Чтобы сервер не отдал недописанный файл, который
телефон сохранил бы навсегда, `npm run build:webapp` собирает рядом и подменяет `public/webapp` готовой сборкой целиком
(`scripts/build-webapp.js`). Файл, найденный в старой папке и открытый уже после подмены, — тоже `404` с `no-store`:
`serve-static` передаёт эту ошибку дальше с уже поставленными заголовками файла (`immutable`, `ETag`, `Last-Modified`,
`Content-Length`, при `Range` — `Content-Range`), и обработчик ошибок `/assets` их снимает. С длиной старого файла ответ
висел бы или ломал следующий ответ на том же keep-alive соединении.

Сжатие (#828): сборка webapp кладёт рядом с каждым текстовым файлом от 1 КБ (`js`, `css`, `svg`, `json`, `webmanifest`,
`html`) копии `.br` (brotli, лучший уровень) и `.gz` — плагин `webapp/precompress.ts`, последним, после service worker.
Сервер (`precompressed` в `httpApp.ts`) отдаёт копию, которую принимает браузер (brotli раньше gzip), с типом и
`Cache-Control` оригинала, `Content-Encoding` и `Vary: Accept-Encoding`; нет копии или она пропала при подмене —
оригинал, как раньше. Стартовая загрузка Mini App — около 160 КБ вместо 580 КБ. JSON `/api` больше 1 КБ сжимает на лету
`compression` (потоков и SSE в API нет); тестовый `watchAnswer` распаковывает ответ перед сверкой со схемой.

Server слушает на порту из `process.env.PORT` (default: 3000).

---

### 3. Middleware Stack (по порядку)

#### A. Request Logger
```typescript
function requestLogger(req, res, next) {
  logger.debug(`${req.method} ${req.path}`, { userAgent, ip });
  const start = Date.now();
  // ...track response time
}
```

**Логирует:**
- HTTP method, path — без query: поиск по истории передаёт в `?q=` то, что ищет пользователь (#269); так же пишет
  `errorHandler` (`path`, не `url`)
- User agent, IP address
- Response time
- Warning при > 5000ms

#### B. Security Headers

`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Content-Security-Policy: default-src
'none'`, в production — HSTS. **Каждый ответ `/api`** — `Cache-Control: no-store` (и `Pragma`/`Expires` для старых
прокси): в ответах записи, суммы и сессии. Раньше условие смотрело `req.path` на «/api/», а внутри роутера путь без
префикса — заголовок не ставился никогда (#272). Свой `no-store` у входа, сессии и CSV убран: их закрывает этот же
заголовок (#275).

#### C. CORS Headers

Mini App и сайт отдаёт этот же сервер — их запросы same-origin, CORS им не нужен; сайты Telegram API не зовут (Mini App
внутри web.telegram.org — фрейм со своим origin); в development webapp ходит в API через прокси Vite (`/api` →
`API_PROXY_TARGET`), тоже same-origin. CORS-заголовки получает только origin из `WEB_APP_URL` (#272). Ему — сам этот origin
с `Allow-Credentials: true`, методы `GET, POST, PUT, PATCH, DELETE, OPTIONS`; `*` не отдаётся никогда. Запрос без
`Origin` (iPhone, curl) и чужой origin заголовков не получают. `Vary: Origin` — всегда; `OPTIONS` отвечает `200` сразу.

**Файл:** [`src/delivery/web/express/middleware/errorMiddleware.ts`](../../../src/delivery/web/express/middleware/errorMiddleware.ts)

#### D2. Web session (FT-128)

Браузер вне Telegram входит через бота и получает httpOnly-cookie `daftar_session` (SameSite=Lax, `Path=/api`, 30
дней). `createWebSessionMiddleware` стоит сразу после CORS, до всех роутеров и лимитов: находит сессию по хешу
cookie и кладёт её пользователя в `req.webSession`. Дальше вход определяется так (`requireAuth`,
`signedInTelegramId`; `optionalAuth` убран в #271): вне production `X-Dev-User-Id`; есть заголовок `Authorization` — только он (`tma <initData>`
Mini App); нет заголовка — сессия браузера. Без всего этого — `401`.

**Файл:** [`src/delivery/web/express/middleware/webSessionMiddleware.ts`](../../../src/delivery/web/express/middleware/webSessionMiddleware.ts)

#### D3. Closed access (FT-153)

Сразу после сессии браузера, до всех роутеров, — `createAllowedUsersMiddleware()`: если задан `ALLOWED_TELEGRAM_IDS`,
запрос, который входит как пользователь не из списка (initData, сессия браузера, вне production `X-Dev-User-Id`), получает
`403 ACCESS_NOT_ALLOWED` — до разрешения пользователя, строка в `users` не появляется. `X-Dev-User-Id`, который не
Telegram id по правилу списка (`telegramIdOf`: `123abc`, `1e3`), тоже `403`; при пустом списке его отказывает
`requireAuth` — `401 INVALID_DEV_USER_ID` (#255). Запрос без входа идёт дальше: маршрут ответит `401`, если ему нужен вход.
Пустой список пускает всех. `403` приходит раньше лимитеров маршрутов, поэтому лог отказов ограничен (FT-166): первый
отказ id — строка `warn` сразу, повторы за 10 минут — одна строка `(repeats)` с `skipped` (`createRefusalLog`, общий
с ботом). Владельца Shortcut (`SHORTCUT_CAPTURE_OWNER`, вне production без него — `X-Shortcut-User-Id`)
проверяет `allowShortcutCapture` — после токена, чтобы ответ на неверный токен не выдавал, кто в списке (FT-155).
В строке отказа — путь без query (#272).

**Файл:** [`src/delivery/web/express/middleware/authMiddleware.ts`](../../../src/delivery/web/express/middleware/authMiddleware.ts)

#### D4. JSON body (#272)

```typescript
router.use(express.json({ limit: JSON_BODY_LIMIT_BYTES })); // 100 KB
```

Тело читается **после** закрытого доступа: тело чужого запроса не читается вовсе. Только JSON — все клиенты шлют JSON,
у парсера форм (`urlencoded`) клиента не было. 100 KB: загрузок нет с #221, самое большое тело — запись или фраза
(quick capture — до 2000 символов, не больше 12 KB JSON). Отказ парсера отвечает своим статусом, не `500`: больше лимита —
`413 PAYLOAD_TOO_LARGE`, не JSON — `400 INVALID_JSON`, другое (неизвестная кодировка…) — его `4xx` с `INVALID_BODY`. В лог —
`Request body refused` с путём и кодом, без сообщения парсера: оно цитирует начало тела.

**Файл:** [`src/delivery/web/express/expressServer.ts`](../../../src/delivery/web/express/expressServer.ts)

#### E. Rate limits (в каждом роутере, до его авторизации)

| Лимитер | Окно | Считает по | Лимит |
|---|---|---|---|
| `standardRateLimiter` — общий (FT-139) | 15 минут | пользователю Telegram: проверенный initData (`Authorization: tma …`), сессия браузера (FT-128), вне production — `X-Dev-User-Id` | 600 |
| | | адресу, если входа нет или initData не прошёл проверку | 100 |
| `aiRateLimiter` — быстрая запись `/api/quick-capture` (до #221 и `/voice/*`) | 15 минут | адресу | 20 |
| `readOnlyRateLimiter` — опрос `GET /api/auth/web-login` (до #205 и `/dashboard`) | 15 минут | адресу | 300 |
| `strictRateLimiter` / `adminRateLimiter` | 15 минут | адресу | 10 / 5 |

Вход в браузере (FT-128): `POST /api/auth/web-login` — `strictRateLimiter` (10 ссылок с адреса за 15 минут), опрос
`GET /api/auth/web-login` — `readOnlyRateLimiter` (страница спрашивает раз в 3 секунды), остальное `/api/auth` —
общий.

Общий лимитер стоит перед авторизацией маршрута, поэтому вход проверяет сам — тем же правилом, что
`requireAuth` (`signedInTelegramId()` в `authMiddleware.ts`). Поддельный initData считается как запрос без
входа и не даёт отдельного счётчика. Ответ сверх лимита — `429 RATE_LIMIT_EXCEEDED`, заголовок
`RateLimit-Limit` называет действующий лимит. Счётчики в памяти процесса: перезапуск их обнуляет.

**Файл:** [`src/delivery/web/express/middleware/rateLimitMiddleware.ts`](../../../src/delivery/web/express/middleware/rateLimitMiddleware.ts)

---

### 4. Routing

Все пути — под `/api`: `createHttpApp` монтирует роутер `buildServer` строкой `app.use('/api', api)`. `buildServer` ставит
общие middleware (раздел 3), после тела — `createAppSignatureMiddleware` (дата подписи iOS-сборки, #450: читается уже
после ответа и только у запроса, который вошёл токеном приложения), затем `GET /health` и роутеры модулей:

```typescript
router.use('/transactions', createTransactionRouter(/* use cases модуля записей, userModule */));
router.use('/quick-capture', createQuickCaptureRouter(quickCaptureModule.getQuickCaptureService(), userModule));
router.use('/accounts', createAccountRoutes(moneyModules.accountModule, userModule));
// … /settings, /categories, /moves, /rates, /auth, /export, /audits, /goals, /sync, /analytics, /subscription
router.use('*', notFoundHandler);
router.use(errorHandler);
```

Роутер модуля лежит рядом с его контроллером (`create…Routes()` / `create…Router()` в
`src/modules/<модуль>/presentation/`); в `src/delivery/web/express/routes/` остались только `healthRoutes.ts` и
`subscriptionRoutes.ts`. Роутеры с пользователем монтируются, только если передан `userModule` (в приложении — всегда).

Дальше путь запроса — на примере `POST /api/transactions` (запись из Mini App: кнопки трат, ручной ввод, очередь без
связи). В роутере записей:

```typescript
router.use(standardRateLimiter);                       // 3.E: лимит до входа
router.post('/', requireAuth, verifyOwnership, createResolveCurrentUserMiddleware(userModule), handler);
```

| Шаг | Что делает | Отказ |
|---|---|---|
| `requireAuth` | вход: вне production и только с этой машины — `X-Dev-User-Id`; без заголовка `Authorization` — сессия браузера (`req.webSession`, 3.D2); иначе `Authorization: tma <initData>` с проверкой подписи и срока (24 часа). Кладёт `req.telegramUser` | `401` плоский: `MISSING_AUTH_HEADER`, `INVALID_AUTH_FORMAT`, `INVALID_AUTH`, `INIT_DATA_EXPIRED`, `MISSING_USER_DATA` (в initData нет `user`), `INVALID_DEV_USER_ID`; без токена бота — `500 AUTH_NOT_CONFIGURED` |
| `verifyOwnership` | `userId` в пути, query и теле (очередь Mini App ещё шлёт его в теле) — только свой Telegram id; владельцем он не становится (FT-162) | `400 INVALID_USER_ID`, `403 ACCESS_DENIED` — плоские, до того как пользователь создан |
| `createResolveCurrentUserMiddleware` | Telegram id → UUID пользователя (`GetOrCreateUserUseCase`, создаёт при первом входе) в `req.currentUserId` | вложенный ответ `handleControllerError` |

Маршрутам вехи 10 и чтениям записей те же два шага даёт `createCurrentUserMiddleware(userModule)` —
`[requireAuth, createResolveCurrentUserMiddleware]`, без `verifyOwnership`: `userId` из запроса они не читают.

**Файлы:** [`expressServer.ts`](../../../src/delivery/web/express/expressServer.ts) (`buildServer`),
[`httpApp.ts`](../../../src/delivery/web/express/httpApp.ts), [`authMiddleware.ts`](../../../src/delivery/web/express/middleware/authMiddleware.ts),
[`currentUserMiddleware.ts`](../../../src/delivery/web/express/middleware/currentUserMiddleware.ts).
**Тесты:** `tests/apiRoutes.test.ts` (401 без входа, `X-Dev-User-Id`, 404 маршрута), `tests/localDevAuth.test.ts`,
`tests/transactionRoutes.test.ts` (чужой `userId` в теле — 403), `tests/legacyUserIdRoutes.test.ts` (FT-162).

---

### 5. Controller

Отдельного класса-контроллера у записей нет: обработчики — функции внутри `createTransactionRouter`.

**Файл:** [`src/modules/transaction/presentation/controllers/transactionController.ts`](../../../src/modules/transaction/presentation/controllers/transactionController.ts)

```typescript
async (req, res) => {
  try {
    // Владелец — из входа, не из тела
    const validationResult = TransactionValidator.validate({ ...req.body, userId: currentUserId(req) });
    if (!validationResult.success) {
      return handleControllerError(ErrorFactory.validation(`Validation failed: …`), res);   // 400
    }
    const transaction = validationResult.data;
    let repeat: Transaction | undefined;
    const createResult = await createUseCase.execute(transaction, { onRepeat: existing => { repeat = existing; } });
    if (!createResult.success) return handleControllerError(createResult.error, res);
    if (repeat) return handleControllerSuccess({ id: repeat.id, transaction: repeat, repeated: true }, res, 200);
    handleControllerSuccess({ id: createResult.data, transaction }, res, 201, SUCCESS_MESSAGES.TRANSACTION_CREATED);
  } catch (error) {
    handleControllerError(error, res);
  }
}
```

**Что делает:**
- Проверяет форму тела — `TransactionValidator.validate` (`src/shared/application/validation/`): сумма (`amountMinor`
  или прежний `amount` в сумах, FT-097), `categoryId` или `category`, `type`, необязательные `description` (до 500),
  дата. Отказ — `400 VALIDATION_ERROR` во вложенной форме.
- Вызывает use case и сам переводит его `Result` в ответ: `handleControllerSuccess` / `handleControllerError`.
- Ловит свои исключения сам (`try/catch` → `handleControllerError`), `next(error)` не зовёт: Express 4 не передаёт
  ошибку async-обработчика в `errorHandler`, поэтому до общего обработчика доходят только ошибки до маршрута (раздел
  «Error Handling Flow»).
- Повтор `clientId` (FT-106): тот же запрос из очереди без связи — `200` с прежней записью и `repeated: true`, новой
  записи нет (`tests/idempotentCreate.test.ts`).

---

### 6. Use Case

**Файл:** [`src/modules/transaction/application/createTransaction.ts`](../../../src/modules/transaction/application/createTransaction.ts)

`CreateTransactionUseCase.execute(transaction, options)` = `prepare` + `createPrepared` одной записи:

```typescript
async execute(transaction: Transaction, options: CreateTransactionOptions = {}): Promise<Result<string>> {
  const prepared = await this.prepare(transaction, options);   // проверка и разрешение, без записи
  if (!prepared.success) return prepared;
  if (prepared.data.repeat) { options.onRepeat?.(prepared.data.repeat); return ResultHelper.success(prepared.data.repeat.id!); }
  const created = await this.createPrepared([prepared.data.transaction]);   // запись в базу
  if (!created.success) return created;
  const [record] = created.data;
  if (record.repeat) options.onRepeat?.(record.repeat);
  return ResultHelper.success(record.id);
}
```

- **`prepare`** — повтор `clientId` (`findByClientId`), сумма в минорных единицах, `type`, `semanticType`, день по
  Ташкенту (`toDateOnly`), категория через порт `CategoryResolver` (id, старое имя или синоним → «Другое», FT-099),
  счёт и валюта через порт `AccountResolver` (FT-101, FT-103; валюта не как у счёта — `400` для ручной записи),
  `source` по умолчанию `manual`. Отказ — `Result.failure` с `ValidationError` и т.п.; запрос к базе здесь может и
  бросить исключение — его ловит `try` обработчика.
- **`createPrepared`** — `repository.createMany(...)`, затем счёт записи в бесплатном лимите (`IncrementUsageUseCase`;
  его сбой только пишется в лог). Сбой записи — `Result.failure(new StorageError(...))` → `500 INTERNAL_ERROR`
  (`tests/storageFailure.test.ts`), кроме двух одинаковых запросов разом: уникальный индекс `(user, clientId)` пускает
  один, второй отвечает записью первого (`repeatsAfterConflict`).
- Тот же `prepare` + `createPrepared` пишет и записи фразы быстрой записи — все или ни одной (#608).

`Result` — `{ success: true, data } | { success: false, error }` (`src/shared/domain/types/Result.ts`).

---

### 7. Repository

**Interface:** [`src/modules/transaction/domain/transactionRepository.ts`](../../../src/modules/transaction/domain/transactionRepository.ts)

**Implementation:** [`SqliteTransactionRepository`](../../../src/modules/transaction/infrastructure/persistence/SqliteTransactionRepository.ts)
— TypeORM над SQLite, единственная (репозитории Supabase убраны в FT-090).

```typescript
async createMany(transactions: Transaction[]): Promise<string[]> {
  if (transactions.length === 0) return [];
  const rows = transactions.map(transaction => this.rowOf(transaction));   // id — randomUUID() здесь
  await this.repository.createQueryBuilder()
    .insert().into(TransactionEntity).values(rows)
    .updateEntity(false)                                                   // ничего не читает после вставки
    .execute();
  return rows.map(row => row.id);
}
```

Один `INSERT … VALUES (…), (…)`: SQLite выполняет оператор в своей транзакции, поэтому записи фразы входят все или ни
одной; не `BEGIN…COMMIT` на соединении — оно у TypeORM с SQLite одно на все запросы. `rowOf` требует уже разрешённые
`categoryId` и `accountId` и считает `searchText` для поиска по истории. Чтения (`query()`) берут запись с её категорией
и без удалённых (FT-105), если не попросить.

---

### 8. Database

- SQLite, файл `data/database.sqlite` (`DATABASE_FILE` в
  [`database.config.ts`](../../../src/shared/infrastructure/database/database.config.ts)), пакет `sqlite3`.
- Два соединения TypeORM на процесс, пула нет. Соединение приложения (`AppDataSource`) — одно на все запросы, кроме
  чтения `GET /api/sync`: его `SqliteSyncStore` читает вторым соединением только для чтения (`SyncReadDataSource`,
  `OPEN_READONLY`, #480), чтобы видеть запись другого запроса целиком после её `COMMIT` или не видеть совсем. Оба
  открывает `initializeDatabases`: сначала приложения с миграциями, потом только для чтения. У обоих `busyTimeout` —
  3 с (`DATABASE_BUSY_TIMEOUT_MS`, #299): столько оператор ждёт базу, занятую другим процессом (бэкап, отчёт).
- Схема — только миграциями TypeORM, их применяет старт приложения после бэкапа в `data/backups/`; `synchronize`
  выключен. Строки TypeORM идут через логгер приложения, категория `DATABASE`, литералы SQL заменены на `?` (#295).
- Сумма хранится целым числом минорных единиц (`amount_minor`), категория и счёт — id (`category_id`, `account_id`).

```sql
INSERT INTO transactions (id, amount_minor, type, …, user_id, category_id, account_id, currency, source, client_id, …)
VALUES ('<uuid>', 2500000, 'expense', …, '<user_uuid>', '<category_uuid>', '<account_uuid>', 'UZS', 'manual', NULL, …);
```

Подробнее: [Database Guide](../08-development/database-guide.md).

---

### 9. Response Formatting

**Файл:** [`src/shared/infrastructure/utils/controllerHelpers.ts`](../../../src/shared/infrastructure/utils/controllerHelpers.ts)

```typescript
export function handleControllerSuccess<T>(data: T, res: Response, statusCode = 200, message?: string): void {
  res.status(statusCode).json({ success: true, data, ...(message && { message }), timestamp: new Date().toISOString() });
}
```

Ответ `POST /api/transactions` (`201`):

```json
{
  "success": true,
  "data": {
    "id": "<uuid>",
    "transaction": { "amountMinor": 2500000, "type": "expense", "categoryId": "<uuid>", "category": "Кафе", "accountId": "<uuid>", "currency": "UZS", "date": "2026-10-16", "userId": "<user_uuid>", "source": "manual" }
  },
  "message": "Transaction created successfully",
  "timestamp": "2026-10-16T10:30:00.000Z"
}
```

`transaction` — запись, как её подготовил use case (категория, счёт и валюта уже разрешены); `id` — рядом. Повтор
`clientId` — `200` с `{ id, transaction, repeated: true }`, где `transaction` — запись из базы. Каждый ответ `/api`
уходит с `Cache-Control: no-store` (3.B).

**Тесты:** `tests/controllerHelpers.test.ts`, `tests/apiRoutes.test.ts`, `tests/idempotentCreate.test.ts`.

---

## Error Handling Flow

### Ошибка в use case или в маршруте

Use case возвращает `Result.failure(error)` (или бросает — сбой запроса к базе); обработчик маршрута отдаёт её в
`handleControllerError` — в любом случае ответ пишет он, во **вложенной** форме:

```typescript
export function handleControllerError(error: unknown, res: Response): void {
  // 4xx — `warn` «Request refused: …» со статусом и кодом; 5xx и неожиданное — `error` со стеком
  if (error instanceof ExternalServiceError) { /* его статус и код, один текст на любую причину (#302) */ }
  if (error instanceof ConfigurationError)  { /* так же (#446) */ }
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ success: false, error: { code, message, timestamp, ...(context && { context }) } });
    return;
  }
  res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: ERROR_MESSAGES.INTERNAL_ERROR, timestamp } });
}
```

Статус задаёт класс ошибки (`src/shared/domain/errors/AppError.ts`): `ValidationError` 400, `AuthorizationError` 403,
`NotFoundError` 404, `ConflictError` 409, `BusinessLogicError` 422, `StorageError` и `ConfigurationError` 500,
`ExternalServiceError` 502.

### Отказ до маршрута → плоская форма

Вход и закрытый доступ (`authMiddleware.ts`), лимиты (`rateLimitMiddleware.ts`) отвечают сами — `{ success: false,
error: "<текст>", code }`, до обработчика маршрута дело не доходит.

### Необработанная ошибка → `errorHandler`

Ошибку, переданную в `next(error)` или брошенную синхронно, — в том числе отказ парсера тела (3.D4) — ловит
`errorHandler`, последний в `buildServer`. Ответ **плоский**:

```typescript
export function errorHandler(error: Error, req: Request, res: Response, _next: NextFunction): void {
  const bodyRefusal = bodyRefusalOf(error);            // 413 PAYLOAD_TOO_LARGE, 400 INVALID_JSON, 4xx INVALID_BODY
  if (bodyRefusal) { /* warn «Request body refused»: путь и код, без тела */ return; }
  logger.error('Express error handler', error, { path: req.path, method: req.method, … });   // путь без query (#269)
  // ValidationError → 400 VALIDATION_ERROR (+ field); ConfigurationError → 500; ExternalServiceError → 502;
  // другой AppError → его статус, code и context; остальное → 500 INTERNAL_ERROR
}
```

Неизвестный путь под `/api` — `notFoundHandler`: `404 NOT_FOUND` плоский, путь без query.

**Файл:** [`src/delivery/web/express/middleware/errorMiddleware.ts`](../../../src/delivery/web/express/middleware/errorMiddleware.ts)
**Тесты:** `tests/apiRoutes.test.ts` («global error handler», «unknown route»), `tests/httpHardening.test.ts` (тело,
#612), `tests/storageFailure.test.ts` (сбой базы — `500`, не `422`), `tests/controllerHelpers.test.ts` (уровень лога).

---

## Error Response Format

Две формы — по тому, кто отвечает; клиенты читают обе (webapp `readServerError`, iOS `ServerError`):

```json
{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "Validation failed: …", "timestamp": "…", "context": { "field": "amount" } } }
```

```json
{ "success": false, "error": "Authorization header required", "code": "MISSING_AUTH_HEADER" }
```

Таблица кодов, `context.resource` у `404` и почему форм две — [`docs/pastel/api.md`](../../pastel/api.md), «Ошибки».

---

## Middleware Order (ВАЖНО!)

```
1. requestLogger                 - Logging
2. securityHeaders               - Security, no-store
3. corsHeaders                   - CORS
4. webSessionMiddleware          - Browser session (FT-128)
5. createAllowedUsersMiddleware  - Closed access (FT-153)
6. express.json(100 KB)          - Body parsing (#272)
7. appSignatureMiddleware        - iOS build signature date (#450), после ответа
8. GET /health, routes           - в каждом роутере: rate limiter → requireAuth → …
9. notFoundHandler               - 404 handling
10. errorHandler                 - Error handling
```

**Порядок критичен:** body parser — после закрытого доступа (тело чужого не читается) и до routes (#272).

---

## Performance

- **Время запроса:** `requestLogger` пишет `debug` с длительностью каждого ответа и `warn` «Slow request detected»
  дольше 5 с (`tests/httpRequestLog.test.ts`).
- **Кэша ответов API нет:** каждый ответ `/api` — `no-store` (3.B). Долго кэшируются только файлы webapp с хэшем в
  имени (раздел 2).
- **База:** соединение приложения одно, пула нет; `GET /api/sync` читает своим соединением только для чтения (#480); ожидание занятой базы — 3 с (раздел 8).

---

## Security Considerations

✅ Вход: подписанный initData Mini App (срок 24 часа), httpOnly-cookie сессии браузера (FT-128), `X-Dev-User-Id` —
только вне production и только с этой машины; закрытый доступ по `ALLOWED_TELEGRAM_IDS` (FT-153)
✅ Владелец записи — из входа; чужой `userId` в запросе — `403` до создания пользователя (FT-162); чужая запись — `403`,
чужая удалённая — `404` (#578)
✅ Security headers, `no-store` on every `/api` answer, no `X-Powered-By` (#272)
✅ CORS only for the origin of `WEB_APP_URL`, never `*` (#272)
✅ JSON body up to 100 KB, read after closed access; over it — `413 PAYLOAD_TOO_LARGE` (#272)
✅ No open redirect: the `/webapp/*` redirect is gone (#272)
✅ Проверка тела в обработчике маршрута (`TransactionValidator`, `Validators`) и в use case
✅ SQL только через TypeORM с параметрами (`:id`, `.values(rows)`)
✅ Ответ об ошибке без стека; сбой внешнего сервиса и конфигурации — одним текстом (#302, #446)
✅ Secrets masked in every log line, the query left out of HTTP lines (#269, `docs/knowledge-base/08-development/logging.md`)
✅ Rate limits per Telegram user / per address (see 3.E)

---

## Критичные файлы

- [`src/delivery/web/express/httpApp.ts`](../../../src/delivery/web/express/httpApp.ts) - `/api` and the webapp
- [`src/delivery/web/express/expressServer.ts`](../../../src/delivery/web/express/expressServer.ts) - `buildServer`: middleware and routers
- [`src/delivery/web/express/middleware/`](../../../src/delivery/web/express/middleware/) - auth, current user, rate limits, errors
- [`src/shared/infrastructure/utils/controllerHelpers.ts`](../../../src/shared/infrastructure/utils/controllerHelpers.ts) - Response helpers
- [`src/modules/`](../../../src/modules/) `*/presentation/` - routers and handlers of every module

---

## См. также

- [Voice → Transaction](voice-to-transaction.md) - Telegram bot flow
- [Architecture Overview](../01-architecture/overview.md) - Clean Architecture layers
- [API контракт вехи 10](../../pastel/api.md) - routes, error codes
