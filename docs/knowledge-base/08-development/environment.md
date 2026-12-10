# Переменные окружения

> Перенесено из `CLAUDE.md` 2026-12-06, чтобы корневые инструкции агента грузились короче. Текст — как был там.

## Environment Configuration

Required environment variables in `.env` file:
- `OPENAI_API_KEY` - For voice transcription and transaction parsing
- `TG_BOT_API_KEY` - Telegram bot token; with `NODE_ENV=production` and polling on (`ENABLE_TELEGRAM_POLLING` not `false`) an empty one stops the start (FT-167)
- `WEB_APP_URL` - Public URL for the web application. The bot links to it — Mini App buttons, «Вернуться в браузер ↗» — only when it is HTTPS (`isHttpsUrl`, #278): Telegram refuses a whole message with a Mini App button to `http://localhost:3000`
- `ALLOWED_TELEGRAM_IDS` - closed access (FT-153): Telegram user ids, comma-separated. The bot ignores anyone else silently (a `warn` with the id in the log), the API answers `403 ACCESS_NOT_ALLOWED` before any user is resolved, итоги дня and reminders go only to them. Empty lets everyone in outside production; with `NODE_ENV=production` an empty list stops the start; an entry that is not a whole number stops it everywhere
- `ADMIN_TELEGRAM_IDS` - optional; the Telegram ids `requireAdmin` lets in (the subscription grant), comma-separated, by the rule of `ALLOWED_TELEGRAM_IDS`: leading zeros are the same id, an entry that is not a whole number stops the start everywhere (#255). Empty — no admin
- `TG_BOT_USERNAME` - optional; the bot's @username for the web login link `t.me/<bot>?start=login_…` (FT-128). When empty the server asks Telegram (`getMe`)
- `FREE_LIMITS_ENABLED` - optional; `true` enforces free-tier limits (50 records, 10 voice inputs a month). Off by default during milestone 10 (decision Д3, FT-091); usage is still counted
- `OPENAI_MODEL` - optional; the text-parsing model, default `gpt-6-luna` (#694: OpenAI shuts `gpt-4.1-mini` down on 2027-01-14; until then `OPENAI_MODEL=gpt-4.1-mini` is the rollback)
- `OPENAI_REASONING_EFFORT` - optional; how much the parsing model reasons: `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; default `none` (read the phrase set best and fastest), any other value is `none` (#694). Not sent to a `gpt-4…`/`gpt-3…` model, which rejects it
- `WHISPER_MODEL` - optional; the voice transcription model, default `gpt-transcribe` (#694: `whisper-1` is shut down on 2027-02-26)
- `AI_DAILY_LIMIT` - optional; how many things the AI reads a day for one person (phrases, voices, payment merchants, questions), default 100, `0` turns it off (#770). Over it: `429 AI_DAILY_LIMIT` with `Retry-After` until midnight in Tashkent, the bot says so in words; a payment goes to «Другое», a simple phrase with a label is written by its label. The count is in memory: a restart starts the day again
- `OPENAI_TIMEOUT_MS`, `OPENAI_MAX_RETRIES` - optional; how long an OpenAI request may take and how often text parsing is retried (0–5), default 20000 ms and 1 (FT-145); a voice upload is not retried. Without them the SDK waits 10 minutes and retries twice
- `TELEGRAM_POLLING_MAX_RETRIES`, `TELEGRAM_POLLING_RETRY_BASE_MS` - optional; how many times polling is launched again while Telegram answers 409 (another process polls the token) and the first delay, doubling; default 5 and 5000 ms. After the last one the bot is `failed`: `/api/health` is 503 and with `NODE_ENV=production` the process exits with code 1 so systemd restarts it (FT-154)
- `SHORTCUT_CAPTURE_TOKEN`, `SHORTCUT_CAPTURE_OWNER` - optional; the iPhone Shortcut's and the iOS app's token for `POST /api/quick-capture` and the Telegram id it writes for (FT-155). `GET /api/quick-capture/ping` checks it for «Проверить связь» and answers nothing but `ok` (#464). The token signs in nowhere else: the six records routes it opened since FT-218 went in #464 — the iOS app reads and edits records with the session of the sign-in (#454), every other route ignores the token (`docs/QUICK_CAPTURE_API.md`). With `NODE_ENV=production` both or neither: the token at least 32 characters, the owner in `ALLOWED_TELEGRAM_IDS`, otherwise the start stops; neither turns the Shortcut off. Revoking: a new token and a restart
- `ALICE_SKILL_TOKEN` - optional; the token in the webhook address of the private Alice skill, `POST /api/alice/<token>` (#914, `docs/ALICE_SKILL.md`). The skill tells the balances of `SHORTCUT_CAPTURE_OWNER` and writes nothing. Not the iOS token: that one writes records. With `NODE_ENV=production` at least 32 characters and with an owner, otherwise the start stops; unset — the route is 404. On the server it is the GitHub secret `ALICE_SKILL_TOKEN`, written by `ops.yml configure`; masked in the logs
- `ALICE_SKILL_ACCOUNT` - optional; part of an account's name (`TBC`, any case): a phrase that names no account gets only the accounts whose name holds it (#916). An account named in the phrase is still told. Not a secret: `ops.yml env-set`
- `DATABASE_TYPE` - optional; only `sqlite` is supported (any other value fails startup). The `supabase-js` path was removed in FT-090 (decision Д6)
- `BACKUP_DIR` - not read by the app: the folder `scripts/backup-db.sh` copies the database to on the live instance, `/mnt/c/KapelkaBackup` synced by Google Drive (FT-157, `docs/knowledge-base/08-development/live-instance.md` «Бэкап»)

**Historical, not active:**
- **Supabase Project ID:** `cttsquvkvkwtxsfrgsrs` — project paused; the app has not talked to Supabase since FT-090, and the leftovers in the repository (the `@supabase/supabase-js` dependency, the `supabase:*` scripts, the root `migrations/` SQL, `SUPABASE_MIGRATION.md`) were removed in #324 — they are in git history. Do not modify the project itself without explicit permission
- **Test User telegramId:** `597843119` (Konan)
- **Production Domain:** `https://sapaev.uz` (owned by Shukur but not an active deployment target as of 2026-08-13)

**Logging:**
- `ADMIN_ALERTS` - optional; `off` turns off the Telegram alerts of `error` lines to `ADMIN_TELEGRAM_IDS` (#702). On whenever there are admins (never under Jest). One kind of error once an hour, its repeats counted into the next alert; 20 alerts an hour at most
- `ERROR_TRACKING_DSN` - optional; the DSN of a Sentry-compatible error tracker (Better Stack Errors, #704). Empty — no tracker. A secret: only its name goes into the repository
- `LOGS_SOURCE_TOKEN`, `LOGS_INGEST_HOST` - optional; the source token and the «Ingesting host» of a Better Stack Logs source (#705). With the token, the journal's lines from `info` up also go to Better Stack (`logShipping.ts`); empty — the journal stays on the server. Secrets: on the server through `ops.yml → configure`
- `KAPELKA_RELEASE` - optional; the release the tracker names; without it the short commit of the running copy
- `LOG_LEVEL` - Log level: `error`, `warn`, `info`, `debug`; without it `info` in production and `debug` elsewhere. Read from the env file too: it is loaded before the logger is created (FT-165)

The application validates these on startup and will exit with descriptive errors if required variables are missing.

**Environment file policy:**
- Tracked: `.env.example` (development) and `ops/live/env.local.example` (the live instance, FT-156) — templates without values.
- Ignored/local: `.env`, `.env.local`, `.env.development`, `.env.*.local`.
- `loadEnvironment.ts` (`src/shared/infrastructure/config/`) loads `.env.local` if present, otherwise `.env`; existing `process.env` values remain highest priority. It runs once, on the first import of `appConfig.ts` or of the Winston logger — both import it first, so `LOG_LEVEL` and `NODE_ENV` from the file reach the logger too (FT-165).
- Jest does not read the env file (#393): `tests/setup/env.ts` puts an empty module in place of `loadEnvironment.ts` for every test file, so a developer's `.env.local` never decides a test; `tests/loggerEnvironment.test.ts` takes the real loader back to test it. Nor does the shell or CI (#406): the setup sets `NODE_ENV=test` and removes every other variable the application reads (`tests/setup/clearedEnvKeys.ts`, kept whole by `tests/shellEnvStaysOutOfJest.test.ts`; `TEST_LOGS` stays). A test sets the variables it needs itself.
- `.env.development` is ignored for backwards compatibility but is not loaded by the app. Use `.env.local` for machine-specific local values.
- Never print real env values in logs/reports; list keys only with values redacted.
