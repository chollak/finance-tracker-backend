# Команды разработки

> Перенесено из `CLAUDE.md` 2026-12-06, чтобы корневые инструкции агента грузились короче. Текст — как был там.

## Development Commands

**Build and Run:**
- `npm run build` - Compile TypeScript to JavaScript in `dist/` folder
- `npm run serve` - Run the compiled application from `dist/index.js`
- `ops/server/kapelka-ops.sh <action>` - the cloud server (#453), called by `deploy.yml` / `ops.yml` / `health.yml` over Tailscale; Claude runs it only through `gh api …/actions/workflows/ops.yml/dispatches` (`server.md`)
- `scripts/live-update.sh` - live instance on the PC only (`~/dev/projects/kapelka-live`, FT-156): refuses off `main` or on a dirty tree, then `git pull --ff-only`, `npm ci`, webapp and server builds, restart of `kapelka.service`, health check
- `npm run report:quality -- --db=<copy of the DB>` - FT-217 capture quality report: read-only on a `.backup` copy (the live `data/database.sqlite` is refused), counts only; on the PC — `live-instance.md`, «Отчёт о качестве записи (FT-217)»
- `npm run eval:capture -- [--repeat=3] [--temperature=0] [--schema]` - #307: sends the set of typical phrases (`tests/fixtures/capturePhrases.json`) to the real model with the key from the env and prints how many came out as expected and in which fields the rest differ; costs cents, not a part of `verify` (the same set runs there offline, `tests/capturePhraseSet.test.ts`) — [`capture-phrase-set.md`](../../../docs/knowledge-base/08-development/capture-phrase-set.md)
- `npm run eval:assistant -- [--only=подстрока]` - #896: the assistant phrase set (`scripts/assistant-eval/phrases.json`: commands that change or delete records, and questions) against the real model; prints how many read as expected and which fields differ; costs cents, not a part of `verify` (the set and scoring run offline in `tests/assistantEval.test.ts`)

**Development (Choose one):**
- `npm run dev:full` - Full-stack development with hot reload
  - Backend: http://localhost:3000 (API + static files)
  - Frontend: http://localhost:5173 (React dev server with hot reload)
  - API calls automatically proxy from frontend to backend
- `npm run dev:miniapp -- --chat-id=<telegram_chat_id>` - 🚀 **RECOMMENDED for phone/Mini App testing**: starts a Cloudflare quick tunnel, updates local `WEB_APP_URL`, updates the Telegram persistent menu button, builds, and runs `npm run serve`
- `npm run miniapp:menu -- status --chat-id=<telegram_chat_id>` - safely inspect current `WEB_APP_URL` + Telegram menu button without printing the bot token
- `npm run miniapp:menu -- set --url=<https_url> --chat-id=<telegram_chat_id>` - update `.env` `WEB_APP_URL` and Telegram menu button for an existing tunnel
- `npm run dev` - Backend only (serves static production build)
- `npm run dev:frontend` - Frontend only (requires backend running separately)
- `npm run dev:backend` - Backend only (same as `npm run dev`)

**Database migrations (FT-090):**
- `npm run migration:show` - Applied/pending migrations and whether the schema matches the entities
- `npm run migration:run` - Back up `data/database.sqlite` to `data/backups/`, then apply pending migrations (the app also does this on start)
- `npm run migration:revert` - Back up, then undo the last migration
- `npm run sync:new-epoch` - A new `epoch` of the iOS sync (#480): every iPhone loads its copy again — after restoring the database from a backup or moving it (`live-instance.md`); `--db=<file>` for another file

**Testing:**
- `npm test` - Run Jest tests (located in `tests/` folder)
- `npm run test:ci` - Jest tests for CI, `verify` and the review sub-chat, on half the cores (`--maxWorkers=50%`): ~75 s instead of ~3.5 min serially. A suite that fails only here shows its real error with `npx jest <file> --runInBand` (troubleshooting.md)
- `npm run typecheck:tests` - Types of `tests/` and `src/` with one `tsc` (`tsconfig.test.json`, #293): Jest does not check them
- `npm run typecheck:scripts` - Types of the TypeScript scripts in `scripts/` (`tsconfig.scripts.json`, #297)
- `npm run analyze` - Run dependency-cruiser (`check:deps`): layer rules and circular imports
- `npm run check:dead` - knip (#327) over backend and webapp: an unused file, export, type or package fails it. Config — `knip.json`; an export used only inside its own file is fine (`ignoreExportsUsedInFile`); one loaded by a dynamic import is marked `@public` in its JSDoc
- `npm run lint` - ESLint over `src/`, `scripts/`, `tests/` (`eslint.config.mjs`, typescript-eslint with types, #839);
  `--max-warnings 0`, cached in `node_modules/.cache/eslint/` (≈25 s cold, <1 s warm). Main rules: no promise left
  unhandled (`no-floating-promises`, `no-misused-promises` — an async Express handler goes through `asyncHandler`,
  `src/shared/infrastructure/utils/asyncHandler.ts`); no `any` in `src/` (#854): a request body is read through
  `requestBody(req)` (`controllerHelpers.ts`), a raw SQL answer through `query<Row[]>()`, outside JSON as text through
  `scalarText()` (`src/shared/domain/text/scalarText.ts`). Scripts and tests may still use `any`.
- `npm run seed:rich [-- --db=…]` - demo at a real person's scale (#948) for user `900000002` (`X-Dev-User-Id`): seven accounts (two hidden, one in dollars), ~580 records over 122 days, a turnover of ~240 million сум, refunds, debts, a deposit, transfers, an exchange, long bank names, a day of 14 million and records in «Проверить». The same every run; check screens on it, not only on `seed:test`. The iOS demo of the UI tests is its twin (`ios/Kapelka/App/DemoCopy.swift`)
- `npm run lint:webapp` - ESLint over `webapp/` (`webapp/eslint.config.js`); a warning fails it as an error does (`--max-warnings 0`, #296)
- `npm run check:bundle` - the Mini App's size on the wire (#829): reads the build in `public/webapp` and measures brotli sizes — the entry chunk, the start (everything `index.html` loads: entry, modulepreloads, CSS), the largest chunk and all JS+CSS — against `webapp/bundle-budget.json`; over a limit it fails and lists the files of what grew. Raise a limit on purpose: edit that file and say why in the PR (a new screen, a needed dependency); first try a lazy import
- Accessibility of the Mini App (#838) runs inside the webapp's Vitest: `webapp/src/app/a11y/screensAccessibility.test.tsx` draws Home, History, Analytics, «Ещё», the accounts, the categories, manual entry, the audit and the record sheet on recorded test answers (`screens.fixture.json`, from `npm run seed:test` on the stand) and fails on a serious or critical axe-core violation; `tokenContrast.test.ts` checks the text/background pairs of `docs/pastel/tokens.json` against WCAG AA in both themes (jsdom cannot see colours). A new screen goes into `SCREENS`; a new answer the screens read — re-record or add it to the fixture
- `npm run verify` - Full pre-commit/pre-push gate: backend build, test types, script types, webapp ESLint, Jest tests (`test:ci`), webapp Vitest tests, webapp build, `check:bundle`, `check:fonts`, `check:tokens` and `check:api`, architecture checks, dead code (`check:dead`)
- `npm run api:types` - The API schema `docs/api/openapi.yaml` → `webapp/src/shared/api/schema.ts` (openapi-typescript, #785); the generated file is not edited by hand. `npm run check:api` (in `verify`) fails when they differ. Every JSON answer of a test server (`listenOnLoopback`, `startTestServer`) of a route the schema describes is checked against it (`tests/helpers/apiContract.ts`): a test fails on a field the schema lacks, misses or types otherwise. A test file whose routes answer with fakes calls `ignoreApiContractInThisFile()`. iOS reads the same schema through the shared examples `tests/fixtures/api/examples.json`: Jest checks each against the schema of its name (`tests/apiExamples.test.ts`), the app decodes every one whole with its own Codable (`ios/KapelkaTests/ApiExamplesTests.swift`); a change of these files runs the CI «iOS» too
- `ios/scripts/test.sh` - iOS app (FT-177): `build-for-testing`, then `test-without-building` on this copy's own simulator «Kapelka <n>», made once from the first iPhone (#690); `KAPELKA_SKIP_BUILD=1` runs again without building; exit code 2 — the tests did not run (no Xcode or no such simulator). `verify` does not see `ios/`: the CI check «iOS» (`.github/workflows/ios.yml`, macOS runner) runs every test of a PR that changes `ios/`, and a PR is not merged without it green; the development sub-chat runs the full script before the PR, the review sub-chat only the suites the PR touches — `ios/scripts/test.sh $(ios/scripts/affected-tests.sh)` ([`docs/tasks/README.md`](../../../docs/tasks/README.md) «Как проверяем», [`ios/docs/testing.md`](../../../ios/docs/testing.md))
- Tests use ts-jest and target Node.js environment; ts-jest only translates each file (`isolatedModules` in `tsconfig.test.json`) and checks no types — a type error in a test fails `typecheck:tests`, not `npm test` (#293)

**Web App (React + Vite):**
- `npm run install:webapp` - Install webapp dependencies  
- `npm run build:webapp` - Build React frontend to `public/webapp/`: Vite builds into `public/webapp.next`, which takes the place of `public/webapp` whole only when complete, so a running server never serves a half-written file; a failed build leaves the old one (`scripts/build-webapp.js`, #380)
