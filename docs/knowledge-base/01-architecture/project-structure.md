# Структура проекта и точки интеграции

> Перенесено из `CLAUDE.md` 2026-12-06, чтобы корневые инструкции агента грузились короче. Текст — как был там.

## Project Structure Notes

- **Source**: All TypeScript code in `src/` compiles to `dist/`
- **Frontend**: React app in `webapp/` builds to `public/webapp/` for Express serving
- **iOS**: SwiftUI app Kapelka in `ios/` (FT-161, [`ios/README.md`](../../../ios/README.md)): phrases by voice or keyboard and Apple Pay payments go through an offline queue to `POST /api/quick-capture` and `/payment` (FT-177…FT-179); the tab «Записи» reads the whole history from the copy on the phone (`ios/Kapelka/Store/`, #481), searches and filters it, and deletes with «Вернуть» and edits a record in its card — type, amount, category, account, date, note (#653) — through the same queue, offline too, with notes about conflicts (FT-218…FT-221, #483) with the session of the sign-in through the bot (#454); a copy of the user's data in SQLite (`ios/Kapelka/Store/`), brought up to the server by `GET /api/sync`, with edits, deletions and «Вернуть» waiting in the same queue (#481, `docs/knowledge-base/07-data-flow/ios-offline-sync.md`); a journal of command runs in the settings (#241). The Shortcut token is in Keychain; signing in the ignored `ios/Config/Signing.local.xcconfig`
- **Tests**: Jest tests in `tests/` folder with `.test.ts` suffix
- **Static Assets**: Express serves the webapp from `public/webapp/` on the root (any other path gets its `index.html`) and the API at `/api` (`createHttpApp`); the old `/webapp` path is gone (#272). Files Vite names by their content (`/assets/*-<hash>.*`) are `public, max-age=31536000, immutable`; `index.html`, the manifest, the service worker and the icons stay `public, max-age=0`, so an update reaches the phone on the next open; a file of `/assets/` that is not in the build is `404` with `no-store`, not `index.html` (#380). Text files go as their prebuilt `.br`/`.gz` copies and JSON of the API over 1 KB is compressed (#828)

## Integration Points

- **Database**: SQLite via TypeORM, schema managed by migrations
- **OpenAI**: Voice transcription using openai package
- **Telegram**: Bot interface using telegraf package
- **Express**: HTTP server built by `createHttpApp` (`src/delivery/web/express/httpApp.ts`): no file uploads since the web voice routes went (#221); a JSON body up to 100 KB, read after closed access (over it — `413 PAYLOAD_TOO_LARGE`), `no-store` on every `/api` answer, CORS only for the origin of `WEB_APP_URL` (development goes through Vite's proxy, same-origin), no `X-Powered-By`, no `/webapp/*` redirect (#272)
