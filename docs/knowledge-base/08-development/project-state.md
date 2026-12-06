# Состояние проекта и режим работы

> Перенесено из `CLAUDE.md` 2026-12-06, чтобы корневые инструкции агента грузились короче. Текст — как был там.

## Current Operating Mode

> ### ⚠️ 2026-11-03 — задачи живут в GitHub
>
> Доска — [Kapelka](https://github.com/users/chollak/projects/1): issues этого репозитория с меткой `board`, колонки Backlog · Очередь ·
> В работе · Проверка · Готово, вид «Ждёт меня». Текущий фокус — в README доски.
>
> | Что | Где |
> |---|---|
> | Задачи, статусы, очередь, текущий фокус | доска Kapelka |
> | Правила доски, цикл задачи, ID и команды `gh` | `docs/tasks/README.md` |
> | Лог решений, новые сверху | `docs/tasks/decisions.md` |
> | Задачи, закрытые до переезда, с отчётами | `docs/tasks/archive/` — только чтение |
>
> **`TASKS.md`, `docs/tasks/backlog.md` и `docs/pastel/tasks.md` — отсылки на доску, задачи туда не писать.**
> Подробности и причина: `docs/tasks/decisions.md`, записи 2026-11-03.

**Goal now:** текущий фокус — в README доски [Kapelka](https://github.com/users/chollak/projects/1); здесь он не повторяется, чтобы не устаревать. Проект развивается, а не пишется заново; старые production/AWS-планы не возвращать.

**Product name (2026-10-28):** Kapelka — one name for the bot, the Mini App and the iOS app (decision 2026-10-28, renamed in FT-168). The repository and the npm package stay `finance-tracker-backend`. Kept on purpose under the old name, because a new one would break data or sign-ins: the cookies `daftar_session` / `daftar_login`, the Dexie database `daftar-offline`, the `localStorage` key `daftar-theme`. The live instance on the PC polls its own new bot Kapelka; @FinanceTrackerDevBot is the Mac's development bot.

**Source of truth for current work:** the board [Kapelka](https://github.com/users/chollak/projects/1) — issues of this repository with the label `board` (FT-049, 2026-11-03); rules: [`docs/tasks/README.md`](../../../docs/tasks/README.md).

**Runtime target now:** the live instance is a systemd service on Shukur's Windows PC (WSL, copy `~/dev/projects/kapelka-live` on `main`, `NODE_ENV=production`, SQLite, Telegram polling of the bot Kapelka) at a fixed tailnet address from `tailscale serve`, updated by `scripts/live-update.sh` — [`docs/knowledge-base/08-development/live-instance.md`](../../../docs/knowledge-base/08-development/live-instance.md) (FT-156; moved on 2026-10-29, one check of FT-159 left — #182). Development: macOS or WSL (Node 22, `.nvmrc`) + SQLite; `npm run dev:miniapp` (Cloudflare quick tunnel) stays for phone testing of a branch. Production/AWS is intentionally parked; `sapaev.uz` and Supabase are not the active dev path.

**Home/Capture UX (2026-10-16):** целевой интерфейс — «Пастель»: правила, токены и компоненты в `docs/pastel/`, экраны — на холсте (ссылка в `docs/pastel/README.md`). Нижнего бара (`FT-086`) больше нет (FT-110): главная — шапка с «Ещё», карточка баланса, плитки месяца и последние операции (FT-111), внизу — поле ввода с чипами частых трат (FT-114; карточка ввода `FT-073`, `FT-074` удалена), фраза открывает проверку записей `/review`. Раздел Design System ниже описывает «Пастель»; гайды в `docs/knowledge-base/10-design-guidelines/` — архив (FT-096).

**State (2026-11-03):** веха 10 «Пастель» в `main` (PR #90), закрытое — `docs/tasks/archive/ft-087-143-pastel.md`; её открытые задачи (FT-089, FT-134…FT-136) — на доске, номера issues — `docs/pastel/tasks.md`. Как всё проверялось и что ещё проверить на телефоне — [`docs/pastel/handoff.md`](../../../docs/pastel/handoff.md).

**Queue:** колонка «Очередь» на доске, сверху вниз; связи «blocked by» — на доске, решения — `docs/tasks/decisions.md`. Реализация только narrow slices в под-чатах разработки; под-чат проверки смотрит diff/tests/screenshots, штаб мержит (роли — ниже). Безопасный план quick capture закрыт полностью: гайд «как записывать операции» через Telegram (`FT-076`, `docs/IOS_SHORTCUT_ACTION_BUTTON.md`) и прямой Shortcut-вызов `POST /api/quick-capture` (`FT-075`). С FT-155 он работает и в production (решение 2026-10-26, живой экземпляр в tailnet): токен `SHORTCUT_CAPTURE_TOKEN` (заголовок `X-Shortcut-Capture-Token`, не короче 32 символов) привязан к одному владельцу `SHORTCUT_CAPTURE_OWNER` из `ALLOWED_TELEGRAM_IDS`; `X-Shortcut-User-Id` необязателен, чужой — 403; `source=ios_shortcut` ставит сервер; неполная настройка в production — ошибка запуска, пустая — 403 `SHORTCUT_CAPTURE_DISABLED`; отзыв — новый токен и перезапуск. Вне production прежние правила: без владельца его называет `X-Shortcut-User-Id`, токен обязателен для запроса с телефона (туннель, Wi-Fi; без него — 403 `SHORTCUT_CAPTURE_TOKEN_REQUIRED`), а `X-Dev-User-Id` действует только для запроса с этой машины (2026-10-21) и никогда в production. Токен — один на сервер, без срока жизни и отдельного rate limit для не-Telegram источника (общий AI-лимит по IP). Не класть реальные токены в репозиторий и клиентские инструкции — только плейсхолдеры. The live semantic smoke (`FT-044`), its debt-linked transaction bug (`FT-072`), read-only historical semantic preview (`FT-045`), budgets page UX cleanup (`FT-055`), transaction row readability (`FT-056`), collapsed semantic corrections (`FT-057`), touch target compliance (`FT-058`), the minimal Home/Capture slice (`FT-073`), the capture action row/states (`FT-074`), the iPhone Action Button guide (`FT-076`), the dev/test Shortcut capture API (`FT-075`), and the guideline polish trio (`FT-059`, `FT-060`, `FT-061`) are done/verified locally. Do not apply data backfills (единственное исключение — FT-108 после просмотра списка Шукуром), close issues outside the task cycle, delete branches, touch production/Supabase, or change product-policy without the explicit stop/ask rules below.

**Stop/ask before:** production deploys, Supabase SQL/migrations, billing/subscription policy changes, rate-limit policy changes, product IA decisions beyond what `docs/pastel/` describes, destructive branch deletion, force dependency upgrades (`npm audit fix --force`).

**Role split (2026-10-26, replaces Hermes):** one top-level Claude Code chat — the **coordinator (штаб)** — keeps the queue and the board, starts sub-chats, merges PRs and reports to Shukur; it writes no code. A **development sub-chat** takes one task in its own worktree and branch from `origin/main`: TDD, `npm run verify`, PR into `main`, no merging. A **review sub-chat** checks the ready PR with fresh eyes: Definition of Done point by point, the diff, `npm run verify`, screenshots for screens. The coordinator merges into `main` itself, without asking, when `verify` is green, review found no blockers or serious issues and the Definition of Done is met (decision 2026-10-27); a DB migration must first pass on a copy of the real database. Only a change to Shukur's real data (a backfill like FT-108) waits for his yes. The full cycle and the stop rules: [`docs/tasks/README.md`](../../../docs/tasks/README.md). «QA by Hermes» in older tasks now means the review sub-chat.
