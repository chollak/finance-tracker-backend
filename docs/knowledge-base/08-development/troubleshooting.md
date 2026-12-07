# Troubleshooting

Решения частых проблем при разработке.

## Environment & Setup

### Environment Variables Missing

**Error:**
```
Configuration validation failed: Missing OPENAI_API_KEY
```

**Solution:**
1. Check `.env` file exists в корне проекта
2. Verify `OPENAI_API_KEY` is set
3. No spaces around `=`: `KEY=value` (not `KEY = value`)
4. Restart server after changes

---

### Port Already in Use

**Error:**
```
EADDRINUSE: address already in use :::3000
```

**Solution:**
```bash
# Find process using port
lsof -i :3000

# Kill process
kill -9 <PID>

# Or use different port
PORT=3001 npm run dev
```

---

## Database Issues

### SQLite: Database File Not Found

**Error:**
```
SQLITE_CANTOPEN: unable to open database file
```

**Solution:**
```bash
# Create data directory
mkdir -p data
chmod 755 data

# Database will be created automatically on first run
npm run dev
```

---

### SQLite: Database Locked

**Error:**
```
SQLITE_BUSY: database is locked
```

**Solution:**
- Only one process can write at a time
- Ensure no other instances running:
```bash
pkill -f "ts-node-dev"
pkill -f "node.*index"
```

---

### Database: schema differs from entities / cannot adopt baseline

**Error / log:**
```
Database schema differs from entities — add a migration
The database does not match the baseline schema, so it cannot be adopted automatically
```

**Solution:** схема меняется только миграциями (FT-090). Добавить миграцию для изменённой сущности или
недостающие колонки — см. [Database Guide](database-guide.md). Копия базы перед миграциями лежит в
`data/backups/`. Supabase как отдельный путь к базе убран; ошибки `supabase.co` больше не относятся к
приложению.

---

## OpenAI API Issues

### Invalid API Key

**Error:**
```
Error: Invalid API key provided
```

**Solution:**
1. Get valid key from [platform.openai.com](https://platform.openai.com/)
2. Update `.env`:
```bash
OPENAI_API_KEY=sk-...
```
3. Restart server

---

### Rate Limit Exceeded

**Error:**
```
Error: Rate limit reached for requests
```

**Solution:**
- Wait and retry
- Check usage в OpenAI dashboard
- Add credits to account
- Implement retry logic with exponential backoff

---

### No Credits / Billing Required

**Error:**
```
Error: You exceeded your current quota
```

**Solution:**
1. Go to [platform.openai.com/account/billing](https://platform.openai.com/account/billing)
2. Add payment method
3. Add credits

---

## Module & Import Errors

### Cannot Resolve Module

**Error:**
```
Error: Cannot find module '../domain/transactionRepository'
```

**Solution:**
1. Check file path is correct
2. Verify file exists
3. Check TypeScript compilation:
```bash
npm run build
```
4. Clear cache:
```bash
rm -rf dist/
npm run build
```

---

### Circular Dependency Detected

**Error** (`npm run analyze` or `npm run check:deps`, dependency-cruiser):
```
  error no-circular: src/modules/a/a.ts →
      src/modules/b/b.ts →
      src/modules/a/a.ts

x 1 dependency violations (1 errors, 0 warnings). … modules, … dependencies cruised.
```

**Solution:**
1. Find circular deps — `no-circular` in `.dependency-cruiser.js` prints each cycle:
```bash
npm run check:deps
```
2. Refactor to break cycle:
   - Move shared code to separate file
   - Use dependency injection
   - Avoid importing modules that import you back

---

## Frontend Issues

### Frontend Not Loading

**Problem:** Opening http://localhost:3000 shows blank page

**Solution:**
```bash
# Rebuild frontend
npm run build:webapp

# Restart server
npm run dev
```

---

### API Calls Failing (CORS)

**Error in browser console:**
```
Access to fetch blocked by CORS policy
```

**Solution:**
- CORS is configured to allow all origins
- Check middleware order в `expressServer.ts`
- Ensure CORS middleware comes before routes

---

## Voice Processing Issues

### FFmpeg Not Found

**Error:**
```
FFmpeg not found, using fallback
```

**Solution:**
```bash
# macOS
brew install ffmpeg

# Ubuntu
sudo apt-get install ffmpeg

# Fallback works, but FFmpeg is better
```

---

### Voice Transcription Failed

**Error:**
```
Error: No speech detected
```

**Solution:**
- Check audio file is valid
- Ensure audio has speech (not just noise)
- Verify OpenAI API key has Whisper access
- Try shorter audio file (< 25MB)

---

## Subscription API Issues

### Invalid UUID Error

**Error:**
```
Failed to create usage limit: invalid input syntax for type uuid: "<telegram_id>"
```

**Cause:**
API получает telegram_id (числовой) вместо UUID — например, когда webapp передает telegram_id напрямую. (Гостевых id
`guest_*` больше нет: гостевой режим убран решением Д4 и в backend — #206.)

**Solution:**
Пользователь берётся из входа и резолвится в UUID через UserModule (FT-162):

```typescript
// В subscriptionRoutes: requireAuth, verifyOwnership, createResolveCurrentUserMiddleware(userModule)
// В SubscriptionController
const userId = currentUserId(req); // UUID вошедшего пользователя
```

**Files:**
- `src/modules/subscription/presentation/subscriptionController.ts`
- `src/delivery/web/express/routes/subscriptionRoutes.ts`

---

## Telegram Bot Issues

### Bot Not Responding

**Problem:** Bot doesn't respond to messages

**Solution:**
1. Check `TG_BOT_API_KEY` в `.env`
2. Verify bot token is valid (check with BotFather)
3. Check server logs for errors
4. Restart server:
```bash
npm run dev
```

---

### Bot Commands Not Working

**Problem:** `/start` command does nothing

**Solution:**
- Check bot handlers в `telegramBot.ts`
- Verify no errors в server logs
- Test with simple text message first

---

### `dev:miniapp`: cloudflared did not open a quick tunnel (FT-170)

**Error:**
```
ERROR: cloudflared did not open a quick tunnel (exited with code 1): failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": context deadline exceeded. Cloudflare is out of reach — is the network up? WEB_APP_URL and the Telegram menu button are unchanged
```

**Cause:** `cloudflared` could not reach Cloudflare — usually there is no network. Before FT-170 the script took the
API address from this line, `https://api.trycloudflare.com`, as the tunnel and wrote it to `.env.local` and the menu
button. Now the address comes only from the box `Your quick Tunnel has been created!`, and on an error neither
`WEB_APP_URL` nor the menu button is changed.

**Solution:** check the network and run `npm run dev:miniapp` again. If an older run did leave
`WEB_APP_URL=https://api.trycloudflare.com`, the next successful run overwrites it; `npm run miniapp:menu -- status`
shows what the env file and the menu button hold now. After sleep the script retries by itself (30 s, 1, 2, 4,
5 minutes) and prints the same reason as `Could not bring the tunnel back: …`.

---

## Performance Issues

### Slow API Responses

**Problem:** Requests taking > 5 seconds

**Solution:**
1. Check logs for slow request warnings
2. Add database indexes:
```sql
CREATE INDEX idx_transactions_user_date
ON transactions(user_id, date DESC);
```
3. Optimize queries
4. Check OpenAI API response time

---

### High Memory Usage

**Problem:** Node process using too much memory

**Solution:**
1. Check for memory leaks:
```bash
node --inspect dist/index.js
```
2. Monitor with:
```bash
ps aux | grep node
```
3. Restart process periodically в production

---

## Testing Issues

### Tests Failing

**Error:**
```
FAIL tests/transaction.test.ts
```

**Solution:**
1. Run individual test:
```bash
npm test transaction
```
2. Check test database setup
3. Verify mocks are correct
4. Clear test artifacts:
```bash
rm -rf coverage/
npm test
```

### HTTP Test Gets 404 or `fetch failed` Only in a Full Run (FT-151)

**Error:** a test that passes alone fails now and then in `npm run test:ci`: `Expected: 201, Received: 404`, or
`TypeError: fetch failed` with `read ECONNRESET` / «other side closed».

**Cause:** the test server listened on port 0 of every interface (`app.listen(0)` binds `[::]`) and the test called
`http://127.0.0.1:<port>`. On macOS the kernel hands out ports one after another and, for `[::]`, does not look at IPv4
listeners, so the server can get a port another program already holds on `127.0.0.1` (VS Code, Notion, GitKraken,
OrbStack…). The request then goes to that program.

**Solution:** start test servers with `listenOnLoopback(app)` or `startTestServer(routes)` from
`tests/helpers/testServer.ts`. They bind `127.0.0.1`, where the kernel skips taken ports, and start the shared rate
limiters with empty counters. `tests/testServer.test.ts` fails on any `listen` call in `tests/` that does not name
`'127.0.0.1'` itself.

### A Test Times Out at 5 s Only When the Mac Is Loaded (#237, #250)

**Error:** `Exceeded timeout of 5000 ms for a test` (or `for a hook`) in a suite that passes alone, while other Jest runs
or sub-chats load the Mac.

**Cause:** setup that is the same for every test done again in every test: all migrations on a fresh SQLite file, or
the 197 records of a board written through the use case (~0.5 s of CPU on an idle Mac). Under load that work alone
goes over Jest's 5 s.

**Solution:** do it once per file with `prepareDatabaseOnce()` from `tests/helpers/testDatabase.ts` and give each test
a copy: `open()` instead of `openMigratedDatabase()`, `newFile()` for a suite that starts the bot over its own file and
opens it again on a restart (a `DatabaseFile`, #294), `copyRowsOf(owner, dataSource, userId)` to add the prepared records to a database the test already uses. Only that
one-off setup gets 60 s; do not raise the timeout of tests.

A voice suite has one more cause (#295): `ProcessVoiceInputUseCase` starts `ffmpeg`, and with the real one installed
every voice test started a process on fake audio. A suite that runs voice fakes it —
`jest.mock('child_process', () => jest.requireActual('./helpers/fakeFfmpeg').childProcessWithFakeFfmpeg())`
(`tests/helpers/fakeFfmpeg.ts`: it copies the voice to the `.mp3`).

### A Suite Fails with `Converting circular structure to JSON` in `test:ci`

**Error:** `Test suite failed to run` — `TypeError: Converting circular structure to JSON … at messageParent
(node_modules/jest-worker/…)`, and no test of the suite is named.

**Cause:** `test:ci` runs suites in worker processes (`--maxWorkers=50%`). When a suite's error cannot be sent back to
the main process as JSON (an error of `execFileSync` that refers to itself, for one), Jest shows this instead of the
real error. Seen with `tests/backupDb.test.ts` on a machine without the `sqlite3` command: `spawnSync sqlite3 ENOENT`.

**Solution:** run that file alone in one process to see the real error: `npx jest tests/backupDb.test.ts --runInBand`.
Do not put `--runInBand` back into `test:ci` for it: serially the run takes ~3.5 min instead of ~75 s.

### A Webapp Test Fails on Another Day (#295)

**Error:** a webapp test that passed yesterday fails with a date in the message — `expected 'Обмен, 30 декабря 2026' to
be 'Обмен, 30 декабря'`, `ЦБ на 14 окт`.

**Cause:** the test's data has fixed dates (or dates counted from today), and the screen writes a date of another year
with its year, «сегодня» and «вчера» for the nearest days. On a real clock the test depends on the day it runs.

**Solution:** run such a test on a fixed day: `vi.setSystemTime(NOW)` in `beforeEach`, `vi.useRealTimers()` in
`afterEach`, dates counted from `NOW` (`AccountsPage.test.tsx`, `AccountPage.test.tsx`). A test that waits for time to
pass uses fake timers and lets more of it pass than the period it checks (`settingsReadFailure.test.tsx`; `wait()` of
`webapp/src/app/router/screenTesting.ts` moves the fake clock when there is one). To check, run the suite with
`new Date()` moved to the edge of a month and a year, in `Asia/Tashkent` and in `UTC` (CI).

### `npm run verify` Runs Out of Memory in the Main Folder

**Error:** `FATAL ERROR: … JavaScript heap out of memory` during `test:ci`, or `jest-haste-map: Haste module naming
collision: finance-tracker-backend`; Jest reports far more than 93 suites.

**Cause:** agent copies of the repo live in `.claude/worktrees/` inside it, and `testMatch` took their tests and
`package.json` too. **Solution:** `jest.config.js` ignores `<rootDir>/.claude/` and `<rootDir>/dist/`
(`testPathIgnorePatterns`, `modulePathIgnorePatterns`). Check with `npx jest --listTests | grep -c test.ts`.

### `npm test` Passes, `verify` Fails in `typecheck:tests` (#293)

**Error:** `npm run typecheck:tests` (a step of `verify`) reports `error TS…` in a test, though `npm test` is green; or
`TS1205: Re-exporting a type when 'isolatedModules' is enabled requires using 'export type'` in `src`.

**Cause:** ts-jest only translates each file on its own (`isolatedModules` in `tsconfig.test.json`) and checks no types:
checking them in every test made Jest about ten times slower. Types of `tests/` and `src/` are checked once, by
`tsc -p tsconfig.test.json`. A file that is translated alone cannot tell a re-exported type from a value.

**Solution:** fix the type in the test; re-export a type with `export type { … } from …`. Run `npm run typecheck:tests`
to see the errors without the whole `verify`.

### `tsc` Takes a Minute or More (#328)

**Error:** `npm run build` or `npm run typecheck:tests` runs a minute or longer; `npx tsc --noEmit --extendedDiagnostics`
shows a `Check time` far above a few seconds.

**Cause:** a `bot.on(filter, ...handlers)` with handlers typed with `BotContext`: Telegraf's `on()` infers
the filter's type from every handler, member by member of the narrowed context. The four text and voice calls of
`registerMessageHandlers()` took 80 of 82 seconds.

**Solution:** for a `message(...)` filter, give `on()` the filter's type as an explicit type argument, as
`messageHandlers.ts` does: `type TextMessageFilter = ReturnType<typeof message<['text']>>`, then
`bot.on<TextMessageFilter>(message('text'), …)`. Typing the handlers with the narrowed context instead, without the
type argument, ends in `TS2769`; that works only for a guard of our own such as `isUnsupportedMessage`, whose handler
takes `MessageContext`. A handler on the plain `Context` is not the slow case (+0.05 s; `BotContext` was +20 s). Not
`Composer.compose(chain)`: it still takes ~15 s and throws
`next(ctx) called with invalid context` on the plain-object contexts of the bot tests. To find the slow call:
`npx tsc --noEmit --generateTrace <dir>` and the longest `checkExpression` in `<dir>/trace.json`.

---

## Logs & Debugging

### Enable Debug Logging

```bash
DEBUG=* npm run dev
```

### View Request Logs

All requests are logged automatically:
```
GET /api/transactions 200 45ms
POST /api/transactions 201 123ms
```

### Check Health Endpoint

```bash
curl http://localhost:3000/api/health
```

Expected response:
```json
{
  "status": "healthy",
  "timestamp": "2026-01-09T...",
  "uptime": 123.45,
  "telegramBot": { "state": "running", "attempts": 1 }
}
```

`503` with `"status": "unhealthy"` means the bot's polling failed for good (`telegramBot.state = failed`, the cause in
`telegramBot.lastError`); `starting`, `retrying`, `running` and `disabled` are `200` (FT-154). `starting` lasts until
Telegram has answered the bot's `getMe`, usually under a second after a start (#280); one that stays means Telegram does
not answer — the network. A wrong token is not it: `getMe` gets `401` and the bot is `failed` at once, the cause in
`lastError`.

### Production process exits right after start

With `NODE_ENV=production` a bot that failed for good shuts the process down with exit code `1`, so systemd restarts
it (FT-154, `docs/knowledge-base/01-architecture/runtime-process-mode.md`). Look for the reason in the journal:

```bash
journalctl -u <service> -n 50 | grep -E "Telegram bot polling failed permanently|down for good|Shutting down"
```

- `401: Unauthorized` / `404: Not Found` — `TG_BOT_API_KEY` is wrong or revoked: fix it in `.env.local`.
- `409: Conflict` — another process polls the same token (the Mac's `npm run dev:miniapp`, a second service): stop it.
  The process retries a `409` with backoff first (`TELEGRAM_POLLING_MAX_RETRIES`, default 5) and exits only after that.
  A launch that has polled for 80 s (`POLLING_STABLE_MS` with the defaults) starts the count anew (FT-167), so a `409`
  long after the start is retried too.
- `Configuration validation failed` with `TG_BOT_API_KEY is required in production` — polling is on and the token is
  empty (FT-167). Put the token in `.env.local`, or set `ENABLE_TELEGRAM_POLLING=false` to run without the bot.

### A restart while the bot is handling a message

On `SIGTERM` the bot stops taking updates and finishes the one it is handling — up to 5 s — before the database closes
(FT-167). The journal shows `Stopping Telegram bot`, then `Telegram bot stopped`. With
`Telegram bot did not stop in time; Telegram sends the updates it did not confirm again after the restart` the handler
(or a launch still waiting for Telegram) did not finish in time: Telegram sends that message again after the start, and
`Telegram sent a handled message again; its records are not written twice` says the bot found its records by the
message's client id instead of writing them again (`… an amount answer again; it is not applied twice` — the same for
an answer to «Сумму»). If the person got no confirmation the first time, the bot sends it then.

### `A Telegram update is still being handled; the next updates of its chat wait for it`

The bot takes the updates of one chat one at a time, and Telegraf no longer cuts a handler after 90 s (#317). This
`warn` says an update (`updateId`, `updateType`) has run for 90 s and goes on: the chat's next messages wait for it,
other chats do not, and polling takes the next batch only after it. A slow voice in a bad network can come close.
Look at the lines of the same update before it (OpenAI, the voice download, a Bot API call).

### `A Telegram update is not done after the limit; …`

The update has hung for ten minutes (`UPDATE_LIMIT_MS`, #317). `… the next updates of its chat no longer wait for it`
(the queue) and `… polling goes on without it` (`bot.catch`; one line per update of the batch that was still held —
the chat's next updates that waited behind it too) mean the bot went on: the chat's next messages are handled, polling
takes the next batch. The person gets no «Попробуйте снова»: the hung handler may still write and confirm, and its
answer goes out if it ends. If it never ends, it stays in memory until the next restart, and Telegram does not send it
again: the next `getUpdates` confirmed the batch. Look at the lines just before it for what it waited for (OpenAI, the
voice download, a Bot API call).

### `A Telegram update failed after the limit; polling had gone on without it, so nobody was told`

An update that was let go at ten minutes (the lines above) ended later with an error (#386). Telegraf no longer waited
for it, so `bot.catch` did not see the error and the person got no «Произошла ошибка»; this `error` line is its only
trace: the update (`updateId`, `updateType` — the same as in the `not done after the limit` lines) and the error with
its stack. Whether the record was written before the failure is in the lines of that update before this one.

### Who was turned away by `ALLOWED_TELEGRAM_IDS`

With a list set, the bot ignores everyone else and the API answers them `403 ACCESS_NOT_ALLOWED` (FT-153). The log
names each refused Telegram id once, at its first refusal: `Telegram update from a user who is not allowed ignored`
(bot) or `Request from a Telegram user who is not allowed refused` (API), with `telegramId`. That is also how to find
your own id. Repeats of the same id within 10 minutes are not written one by one (FT-166): when the 10 minutes are
over, one line with `(repeats)` says how many were skipped (`skipped`, `windowMinutes`). Someone who keeps writing
costs one line per 10 minutes, not one per message. The windows chain: the next one starts at the `(repeats)` line, so
a refusal of the same id within 10 minutes after it goes into the next summary, without its `path` or `updateType`.

```bash
journalctl -u <service> --grep "not allowed" --no-pager | tail -n 20
```

- No `(repeats)` line — the id was refused once in those 10 minutes.
- The counts live in the process: a restart forgets them, and refusals not yet summarised at the restart are not
  written. After it, the first refusal of an id is written at once again.
- The process remembers up to 1000 refused ids. Past that, the id refused longest ago is forgotten — its `(repeats)`
  line goes out first — and is written again as new when it comes back.

---

## Common Solutions Summary

| Problem | Quick Fix |
|---------|-----------|
| Port in use | `lsof -i :3000`, `kill -9 <PID>` |
| Env vars missing | Check `.env` file, restart server |
| Database locked | Kill other processes |
| OpenAI errors | Verify API key, check credits |
| Frontend broken | `npm run build:webapp` |
| Bot not working | Check token, restart server |
| Slow requests | Add indexes, optimize queries |
| Live instance: `git pull` fails | HTTPS remote — [Live Instance on the PC](#live-instance-on-the-pc) |
| Live instance: no fresh backups | `journalctl -u kapelka-backup.service` — [Backup Fails](#backup-fails) |
| Subscription UUID error | Resolve telegram_id → UUID in controller |

---

## Live Instance on the PC

Живой экземпляр на ПК с WSL, его установка, обновление и откат — [live-instance.md](live-instance.md). Команды ниже —
в WSL, в копии `~/dev/projects/kapelka-live`.

### `live-update.sh` Refuses to Run

| Сообщение | Что значит и что делать |
|---|---|
| `the live copy is on '…', not main` | Копия на откате или на другой ветке. Когда исправление в `main`: `git switch main`, затем `scripts/live-update.sh` |
| `the working tree has changes` | В живой копии правили файлы. `git status`, `git diff` — нужное перенести в репозиторий через PR, потом `git restore .`; лишние файлы — сначала `git clean -n` (список), затем `git clean -f`. `data/` и `.env.local` в git не входят, их это не трогает |
| `.env.local is missing` | Шаг 5 в [live-instance.md](live-instance.md) |
| `commit(s) that are not in origin/main` | В живой копии сделали коммит: `git log --oneline origin/main..HEAD`. Нужное перенести через PR, затем `git reset --hard origin/main` |
| `the native sqlite3 module does not load` | `npm ci` поставил сборку `sqlite3`, которая здесь не грузится; причина — строками выше. `GLIBC_2.38' not found` — Ubuntu ниже 24.04 (glibc < 2.38), готовой сборке `sqlite3` 6 её мало (FT-048): `echo build_from_source=sqlite3 >> ~/.npmrc`, затем `scripts/live-update.sh` ещё раз — `npm ci` соберёт модуль из исходников ([live-instance.md](live-instance.md#4-wsl-node-и-копия-devprojectskapelka-live), шаг 4). Сервис не перезапускался и работает на прошлой версии, но его следующий старт уже не поднимется: повторить сразу или откатиться на `live-good` |

### Git Pull Fails on the PC

**`Permission denied (publickey)`** — копию склонировали по SSH, а ключа на ПК нет. Репозиторий публичный, живой копии
пушить нечего — переключить на HTTPS:

```bash
git remote set-url origin https://github.com/chollak/finance-tracker-backend.git
git pull --ff-only origin main
```

**`Not possible to fast-forward`** — в живой копии есть свои коммиты: `git log --oneline origin/main..main`. Нужное
перенести через PR, затем `git fetch origin && git reset --hard origin/main`.

**`Could not resolve host`** — у WSL нет сети или DNS: `curl -sI https://github.com`, `cat /etc/resolv.conf`.

### Service Restarts in a Loop or Is `failed`

```bash
systemctl status kapelka.service --no-pager
journalctl -u kapelka.service -n 100 --no-pager   # без группы adm — через sudo
```

Выход из-за бота (`401`, `409`) — раздел [Production process exits right after start](#production-process-exits-right-after-start).

| В журнале | Причина |
|---|---|
| `Configuration validation failed` | Настройка в `.env.local` не проходит проверку на старте; список ошибок — в той же записи (`errors`). Например, `ALLOWED_TELEGRAM_IDS is required in production` (FT-153) или Shortcut задан наполовину, токен короче 32 символов, владелец не в `ALLOWED_TELEGRAM_IDS` (FT-155) |
| `Telegram bot polling failed permanently` сразу после старта, без `409` | Нет сети на старте: в production процесс выходит (FT-154), systemd запускает его снова с растущей паузой |
| `NODE_MODULE_VERSION` | `node_modules` собраны под другой Node: `scripts/nvm-exec.sh npm ci --include=dev` |
| `SQLite package has not been found installed` | Нативный модуль `sqlite3` не загрузился; TypeORM прячет причину. Показать её: `scripts/nvm-exec.sh node -e "require('sqlite3')"`. `GLIBC_2.38' not found` — Ubuntu ниже 24.04 (glibc < 2.38), готовая сборка `sqlite3` 6 ей не подходит (FT-048): `echo build_from_source=sqlite3 >> ~/.npmrc`, затем `scripts/live-update.sh` — его `npm ci` соберёт модуль из исходников ([live-instance.md](live-instance.md#4-wsl-node-и-копия-devprojectskapelka-live), шаг 4) |
| Строки без времени и уровня, не JSON (`[TELEGRAM] Daily summary not sent { … }` в несколько строк); `LOG_LEVEL` из `.env.local` не действует | Сборка до FT-165: логгеры слоя application писали через запасной `console`, а Winston создавался раньше, чем загружался `.env.local`. Обновить живую копию (`scripts/live-update.sh`) |
| `start request repeated too quickly` | Сработал лимит стартов (на systemd 249 / Ubuntu 22.04 — после ~20 быстрых перезапусков, например при долгом отсутствии сети). Исправить причину, затем `sudo systemctl reset-failed kapelka.service && sudo systemctl start kapelka.service` |

### Backup Fails

Ночной бэкап (FT-157) — раздел «Бэкап» в [live-instance.md](live-instance.md#бэкап-ft-157). Последний запуск и его
причина:

```bash
systemctl list-timers kapelka-backup.timer
journalctl -u kapelka-backup.service -n 20 --no-pager
```

После исправления — `sudo systemctl start kapelka-backup.service`: копия сразу, не дожидаясь ночи.

| В журнале | Что значит и что делать |
|---|---|
| `BACKUP_DIR is not set` | Нет строки `BACKUP_DIR=/mnt/c/KapelkaBackup` в `~/dev/projects/kapelka-live/.env.local` или она пустая — дописать |
| `does not exist or is not a folder` | Папки нет: создать `C:\KapelkaBackup` в Windows. Если `ls /mnt/c` пуст, WSL не смонтировал диск C: — PowerShell `wsl --shutdown`, затем `Start-ScheduledTask -TaskName 'Kapelka WSL'`. Скрипт папку не создаёт намеренно: иначе она оказалась бы внутри WSL |
| `is on the same disk as …/data` | `BACKUP_DIR` указывает внутрь WSL (`~/…`, `/home/…`) — копия умерла бы вместе с базой. Указать папку на C: (`/mnt/c/…`) |
| `is not writable` | Папку создали от другого пользователя Windows или только для чтения: свойства папки → Безопасность |
| `sqlite3 is not installed` | `sudo apt-get install -y sqlite3` |
| `another backup is running` | Второй запуск, пока идёт первый (ручной и по таймеру). Ничего не записано; через минуту `sudo systemctl start kapelka-backup.service`. Если первого нет (`pgrep -fl backup-db.sh` пуст), а сообщение повторяется — `fuser -v ~/dev/projects/kapelka-live/data/backups/.backup-db.lock` |
| `WARNING: this copy has N records, the previous one … has M` | Запуск прошёл, но в новой копии меньше половины записей предыдущей. Если базу потеряли (переустановка WSL) — `sudo systemctl stop kapelka-backup.timer` и «Восстановление» в [live-instance.md](live-instance.md#восстановление) из копии до потери; если записи удалили намеренно — ничего |
| `WARNING: the clock is behind the newest copy` | Часы WSL отстали: `date`, в PowerShell `wsl --shutdown` и снова `Start-ScheduledTask -TaskName 'Kapelka WSL'`. Копия этого запуска сохранена, но по имени выглядит старше |
| `fails PRAGMA integrity_check` | Копия не прошла проверку — скорее всего, повреждена живая база: `sqlite3 -readonly data/database.sqlite 'PRAGMA integrity_check;'`. В облачную папку ничего не записано, прошлые копии целы. Если и живая не `ok` — восстановление из последней хорошей копии (раздел «Восстановление») |
| `cannot rename` или `cannot delete the old copy` | Windows держит файл (антивирус, Google Drive). Скрипт повторяет переименование три раза; если копия этого запуска не встала на место, следующий запуск снимет новую. Повторяется каждую ночь — посмотреть, кто держит файл |
| `never read as whole JSON` | База скопирована, а `data/patterns.json` или `data/learning-data.json` не читается как JSON. Приложение тогда само берёт `data/*.seed.json`; испорченный файл можно убрать в `data/backups/` |
| `kapelka-backup.timer` не загружается: `Failed to parse calendar specification` | Нет часовых поясов: `sudo apt-get install -y tzdata`, затем `sudo systemctl daemon-reload` |
| Копии на C: свежие, в Google Drive — старые | Drive for desktop не запущен (в Windows никто не входил) или на паузе. Войти в Windows, проверить значок Drive в трее |

---

## Getting Help

### Check Logs First

```bash
# View full logs
npm run dev
```

### Verify Setup

```bash
# Test environment
node -e "console.log(process.env.OPENAI_API_KEY)"

# Test database
sqlite3 data/database.sqlite ".tables"

# Test OpenAI
curl https://api.openai.com/v1/models \
  -H "Authorization: Bearer $OPENAI_API_KEY"
```

### Documentation

- [Quick Start](quick-start.md) - Setup guide
- [Database Guide](database-guide.md) - Database issues
- [`PROJECT_DOCUMENTATION.md`](../../archive/PROJECT_DOCUMENTATION.md) - historical snapshot (archive)

---

**Не нашли решение?** Проверьте логи, environment variables, и перезапустите сервер - это решает 90% проблем!
