# Логирование

> Перенесено из `CLAUDE.md` 2026-12-06, чтобы корневые инструкции агента грузились короче. Текст — как был там.

## Logging

The application uses **Winston** for structured logging with category-based filtering.

**Location:** `src/shared/infrastructure/logging/`

**Usage:**
```typescript
import { createLogger, LogCategory } from '../shared/infrastructure/logging';

const logger = createLogger(LogCategory.TRANSACTION);
logger.info('Transaction created', { transactionId: '123', userId });
logger.error('Failed to save', error);
```

**Log Categories:** source of truth is the `LogCategory` const in `src/shared/domain/ports/Logger.ts` — read it instead of relying on a copy here. It groups categories into System, Security, Business Logic, External Services and Request Handling.

**Output Format:**
- Development: Colorized, human-readable
- Production: JSON (for log aggregators)

**What never reaches the log (#269):** the journal on the PC is read by sub-chats and pasted into chats and issues.
- **Secrets — masked by the logger itself** (`redact.ts`), in the message, the error, its stack and every field, however deep: a Telegram bot token `<id>:<secret>`, the colon plain or `%3A` (Telegraf puts it in every link, `…/file/bot<TOKEN>/…`; the bot id stays), an OpenAI key `sk-…`, and the values of `TG_BOT_API_KEY`, `OPENAI_API_KEY`, `SHORTCUT_CAPTURE_TOKEN`, plain or URL-encoded. Fields named like `token`, `authorization`, `cookie`, `initData`, `secret`, `password` are `[REDACTED]` whatever they hold. Still, do not log a URL from `getFileLink` or a request header — the mask is the backstop, not the rule. The patterns must stay linear (a match starts only where a run starts — the request logger writes a path anyone can send; `tests/logRedaction.test.ts` times 100 000 digits), and a line of a level that is off is dropped before it is masked.
- **What the user wrote or said — not logged, by the code that logs:** no phrase, heard text, amount, note, merchant, AI answer or search query (`?q=` — HTTP lines write `req.path`, not `req.url`). Log counts and signs instead: `textLength`, `contentLength`, the corrected field names, a record's shape (`transactionLogFields()` in `voiceProcessing/application/captureLogFields.ts`: type, currency, `hasAmount`, `hasMerchant`, `hasNote`, confidence) — as quick capture does.
- **TypeORM's own lines go through this logger too**, category `DATABASE` (`database.config.ts`, #295), not `console.log`: a failed query with its SQL and the error's message, both with every literal as `?` (TypeORM writes a number — a record's amount — straight into the SQL for SQLite, and SQLite's error quotes the SQL), table and column names kept; never its parameters, nor the error's stack, where sqlite3's verbose mode writes them; a failed migration; TypeORM's warnings in development only. So Jest prints none of them, like every other line.

## The request's id (#701)

Every HTTP request and every Telegram update runs in a request context (`requestContext.ts`, `AsyncLocalStorage`); the logger adds its `requestId` to every line written inside it.

- HTTP: `requestIdMiddleware` takes the client's `X-Request-Id` when it looks like an id (`[A-Za-z0-9_-]{8,64}`), otherwise makes a UUID; every answer carries it in `X-Request-Id` (the header only: bodies stay as the clients know them). The Mini App (#708) sends its own id with every request (`newRequestId()` in `webapp/src/shared/api/requestId.ts`, 16 hex characters) and keeps the answer's in `ApiError.requestId`; a failed read (`ReadFailed`) shows «Номер запроса: …» when the server answered — search the log by it. iOS does not send or show it yet.
- HTTP, each answer (#831): one `info` line `Request` from `requestLogger` with `method`, `route` (the template — `/api/transactions/:id`, `unmatched` when no route matched; never the path's ids or the query), `status` and `durationMs`; a 5xx is `warn`. The SLOs and the Better Stack dashboard count these lines — [`slo.md`](slo.md).
- Bot: `tg-<update_id>`. `bot.catch` runs outside the update's context and names it itself.
- Schedulers and startup run outside any request: their lines have no `requestId`.

To follow one request: `journalctl -u kapelka | grep <requestId>`.

## Alerts and the error tracker (#702, #704)

`logger.error` hands each line to the error sinks (`setErrorSink`) after writing it: the masked message, the category, the error and the request's id — never the line's context. A line written while the sinks run reaches none of them, so a failed alert that logs its failure is no loop. Two sinks:

- **Admin alerts** (`adminAlerts.ts`, started by the bot, `adminAlertsSetup.ts`): a Telegram message to `ADMIN_TELEGRAM_IDS` with the category, the message, the error's name, code and message, the first frame of our code and the request's id. One kind (category + message + error name) once an hour, its repeats counted into the next one; 20 an hour at most. A message that did not go is a `warn` line. Off: `ADMIN_ALERTS=off`.
- **Error tracker** (`observability/errorTracking.ts`, `@sentry/node`, errors only): on with `ERROR_TRACKING_DSN`. `scrubEvent` keeps the method and the path of the request and drops its query, body, headers and cookies, the user, the breadcrumbs, the frames' variables and the host's name; the texts are masked by `redact.ts`. No tracing, no default integrations.

A crash (`uncaughtException`, `unhandledRejection`) is an `error` line first; the process exits 1 two and a half seconds later, after the alert and the tracker had their moment — systemd starts it again.

Because of these sinks an `error` line is an alarm: a refusal the user caused (a validation error, a 4xx) is a `warn`, as `handleControllerError` writes it.

## Counters and the morning digest (#703)

Counters of what happens, numbers only (never a phrase, an amount or a category of a record). The port is `MetricsRecorder` (`shared/domain/ports/Metrics.ts`); application code takes it from `getMetrics()` (`shared/application/metrics`, a registry like the logger's; nothing registered — nothing counted, as in most tests) and wraps an outside call in `timed(name, call)`, which counts `<name>.calls`, `<name>.errors` and `<name>.ms`.

- Kept by `DailyMetrics` (`shared/infrastructure/metrics/`): in memory by day (Tashkent) and name, added to the table `metrics_daily (day, name, value)` every minute and on shutdown.
- Counted now: `openai.chat.*` and `openai.chat.tokens`, `openai.transcribe.*`, `http.2xx…5xx` (requestLogger), `errors.total` and `errors.<category>` (an error sink), `alerts.sent`; the digest adds `records.<source>`, `records.total` and `capture.leftovers` from the tables for the day it reports.
- **Morning digest** (`dailyDigest.ts`, started by `startMetrics` in `src/index.ts`): at 09:00 Tashkent, to `ADMIN_TELEGRAM_IDS` through the Bot API — yesterday against the week's average, a count over twice the average marked. Once a day: the day's `digest.sent` row is written before sending. Off with `ADMIN_ALERTS=off`.
- **Owner's dashboard (#895):** `getOrCreate` of a user marks the day in `activity_days (user_id, day)` (`MetricsRecorder.seen`, written with the counters; filled back from records and transfers by the migration; erased by «Удалить мои данные»). `ProductMetrics` sets per day `product.users.total|new`, `product.active.day|week|month`, `product.retention.d1|d7|d30.cohort|returned` (signed up N days before, active that day), `product.writers`, `records.*`, `capture.leftovers`. `MetricsShipping` sends every row of the last days to Better Stack Metrics as gauges `kapelka_<name>` (dots → `_`, `dt` = noon of the day in Tashkent) through the journal's source (`LOGS_SOURCE_TOKEN`, `LOGS_INGEST_HOST`, `/metrics`): 30 days a minute after a start, then today and yesterday hourly. Metrics stay 30 days there (logs 3). Dashboard «Kapelka продукт» — chart by day with `max` of the gauge. Counts only: no one is named, no amount leaves.
- **From the cloud:** `ops.yml` → `metrics` prints the last 8 days of the table (`kapelka-ops.sh metrics`).

A new counter: `getMetrics().count('area.thing')` or `timed('service.call', …)`, and a line in `digestText()` if it belongs in the digest.

## The journal in Better Stack (#705)

With `LOGS_SOURCE_TOKEN` (and `LOGS_INGEST_HOST`) set, Winston has a second transport (`logShipping.ts`, `@logtail/winston`): every line from `info` up, as masked as the journal's, goes to Better Stack Logs in batches. A failed send is dropped quietly. Shutdown and a crash wait up to two seconds for the last batch. Search there by `requestId`, `category` or time; Claude reads it through the Better Stack connector (#706).

## Errors of the clients (#704)

The Mini App reports what it caught — a screen that fell (`ErrorBoundary`), an uncaught error, a rejected promise — to `POST /api/client-errors` (`webapp/src/shared/api/clientErrors.ts`): the error's name, message and stack, the screen's path without its query; the same error once a session, ten reports at most. The server (`clientErrorRoutes.ts`, signed-in users, 30 reports per 15 minutes each) writes it as an `error` line of category `CLIENT` — «Client error: webapp render» — so it reaches the admins' alert, the tracker and Better Stack like the server's own errors. Addresses are cut out of the message and the stack (a bundle's URL names the server). The iOS app reports its crashes and hangs the same way, with `platform: ios` (#747): MetricKit hands the diagnostics of earlier runs over on a later launch (`ios/Kapelka/Diagnostics/CrashDiagnostics.swift`), at most five a delivery — the exception type and code, the signal, the termination reason or the hang's length in the message, the call stack tree (binary names and offsets) as the stack, the build number as the version. Without a session or a connection a report is lost.
