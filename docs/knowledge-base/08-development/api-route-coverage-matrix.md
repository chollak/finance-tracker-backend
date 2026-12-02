# API Route Coverage Matrix

> Status: FT-022 audit. This matrix records current API route families and their automated route-level test coverage. It is a planning artifact for future route tests, not a requirement to test every route.

## Current Baseline

Current route-level suite:

```text
tests/apiRoutes.test.ts
```

Current full verification after FT-020A:

```text
12 suites passed
143 tests passed
npm run verify passed
```

## Coverage Philosophy

Do not test every route mechanically. Prioritize route tests for:

- auth / guest / ownership boundaries
- client validation vs server error mapping
- response-shape contracts used by frontend/bot
- route wiring that uses multiple middlewares
- high-risk money/debt/subscription actions

Prefer unit/use-case tests for pure business logic and route tests for HTTP/middleware behavior.

## Route Family Matrix

| Route family | Representative routes | Current route-test coverage | Risk | Recommendation |
|---|---|---:|---|---|
| Health / global middleware | `GET /api/health`, 404, CORS, malformed JSON, global error handler | partial/high-value covered | low | Keep current coverage. |
| Voice | removed in #221 with the controller and its multer upload: no client called them (the bot takes a voice from Telegram, iOS sends text to `/api/quick-capture`) | `tests/deadVoiceRoutes.test.ts`: `POST /api/voice/text-input` and `/voice-input` are `404`; the bot's voice leaves no file (`tests/voiceUploadCleanup.test.ts`, FT-216) | — | — |
| Debt | removed in #265 (decision 2026-11-04): out of the interface since Д2, nothing called them; the `debts` and `debt_payments` tables stay, and a record once written by a debt is read, changed and deleted like any other (`tests/debtLinkedRecords.test.ts`) | `tests/deadDebtRoutes.test.ts`: the eleven routes are `404` | — | — |
| Transaction | history, totals, frequent, CRUD, restore (the global admin `GET /analytics` removed in FT-174; the archive and the old `/analytics/*/:userId` in #273 — analytics is `/api/analytics`, FT-120; `GET /user/:userId` in #289) | resource by-id ownership/404/update validation covered; every by-id route `401` without sign-in, someone else's record `403`, unknown `404` (#271, `tests/transactionRoutes.test.ts`); every `:userId` route and `POST /` user-from-auth covered (FT-162); `tests/deadTransactionRoutes.test.ts`: the eleven removed routes are `404`; a record archived before #273 stays out of every read (`tests/archivedRecords.test.ts`); broader CRUD gaps remain | high | Add more focused coverage before any transaction controller split/refactor. |
| Budget | removed in #264 with `BudgetModule` (decision 2026-11-04): out of the interface since Д2, nothing called it; the `budgets` table stays | `tests/deadBudgetRoutes.test.ts`: the eight routes are `404` | — | — |
| Subscription | status, grant (`check-limit`, `cancel`, `start-trial` removed in #320: no client called them; the bot uses the use cases) | use-case level; status: user from auth, someone else's id `403`, non-string `400` (FT-162, `tests/legacyUserIdRoutes.test.ts`); grant: body and target checks, `grantedBy` from the signed-in admin (`tests/grantBody.test.ts`); `tests/removedSubscriptionRoutes.test.ts`: the three removed routes are `404` | low | — |
| User | removed in #274: `GET /api/users/:telegramId`, `POST /api/users`, `PUT /api/users/:id` had no client, and `PUT` wrote the time zone unchecked; a user is made on the first request, settings change through `PATCH /api/settings` | `tests/deadUserRoutes.test.ts`: the routes are `404` and change no `users` row; `PATCH /api/settings` refuses `timezone` (`400`) and still saves a setting | — | — |
| Dashboard | removed in #205 with `DashboardService`, `AlertService` and `requirePremium`: nothing called it | `tests/deadDashboardRoutes.test.ts`: the seven routes are `404` | — | — |
| OpenAI usage | removed with `OpenAIUsageModule` (FT-174): `requireAdmin` without `requireAuth` always answered `401`, nothing called it | `tests/deadAdminRoutes.test.ts`: the routes are `404` | — | — |
| App token (#464; FT-218 until then) | capture: `POST /api/quick-capture`, `/payment`; its check `GET /api/quick-capture/ping`. The six records routes it opened since FT-218 sign in as every route | `tests/appTokenRoutes.test.ts`: the six with the token only — `401`, with initData and the session as before; the ping's answers; **every route of `buildServer`** with the token only vs. without — exactly these three differ | high | When a route is added or its sign-in changes, the sweep says whether the token opens it |

## Current Tested API Behaviors

From `tests/apiRoutes.test.ts`:

- `GET /api/health` returns healthy JSON; `tests/healthRoute.test.ts` — `503` when the bot failed for good, `200` otherwise (FT-154).
- unknown API route returns 404 JSON with original path.
- CORS preflight short-circuits with 200.
- `POST /api/voice/text-input` — its checks went with the route (#221), then from the debt routes (#265); the JSON
  body of a signed-in write is now checked on the records route.
- Records routes:
  - read the JSON body of a signed-in user's record (`201`)
  - refuse a guest id without auth (`401`)
  - reject a list without auth (`401 MISSING_AUTH_HEADER`)
  - allow dev auth bypass in non-production; the Telegram id in the path reaches the use case as the owner's UUID
  - map a record that is not there to 404, not 500
- Global error handler:
  - `ValidationError` → 400
  - generic `Error` → 500
  - malformed JSON → 400 `INVALID_JSON`

From `tests/httpHardening.test.ts` (#272), on `createHttpApp` over the real `buildServer`:

- `/webapp//…`, `/webapp/\…`, `%2F%2F`, `%5C` and their root forms send nobody to another host (no open redirect)
- no `X-Powered-By`; `Cache-Control: no-store` on every `/api` answer — 200, 401, 403, 404, 400, 413, preflight
- a JSON body over 100 KB → 413 `PAYLOAD_TOO_LARGE` (with and without `Content-Length`); a stranger's body is not read
  (403 first); a form body is not read; the longest phrase and payment of the iPhone by token still pass
- the log of a broken body and of a stranger's request: path and code, no body, no query
- CORS only for the origin of `WEB_APP_URL`, with credentials and `PATCH`, never `*`

From `tests/webAppCacheHeaders.test.ts` (#380), on `createHttpApp` over a folder shaped like `public/webapp`:

- `/assets/*-<hash>.*` (js, css, woff2; a hash with `-` and `_` too; GET and HEAD) — `public, max-age=31536000, immutable`
- `/`, `/index.html`, a client route, `manifest.webmanifest`, `sw.js`, `registerSW.js`, `workbox-*.js`, icons, a file
  in `assets/` without a hash — `public, max-age=0`
- a file of `/assets/` that is not in the build (an old chunk, `/assets/`, a nested path) — `404` with `no-store` and no
  `ETag`, not `index.html`; client routes, `/assetsfoo` and `/webapp/assets/…` are still `index.html`
- a file gone between stat and open (the moment of the swap; a 50 KB chunk with `Range`, a 5-byte file) — a whole
  `404 Not Found` with `no-store`, without the file's `ETag`, `Last-Modified`, `Content-Length` or `Content-Range` and
  not the `immutable` set for it; the next request on the same kept-alive connection gets its own answer
- `webapp/public/assets/` does not exist: a file there would land in the build's `assets/` without a hash
- `/api/*` keeps `no-store`, `/api/assets/…` included

From `tests/buildWebapp.test.ts` (#380): `npm run build:webapp` builds into `public/webapp.next` while `public/webapp`
stays the old build, then swaps it in whole; a failed build, one without `index.html` or a failed second rename leaves
the old build; nothing is left beside it; `build:webapp` (and so `postinstall`) runs the script.

From `tests/legacyUserIdRoutes.test.ts` (FT-162), for every legacy route with `:userId` (transactions,
subscription status; the dashboard ones until #205 removed them, the budget ones until #264, the debt ones until #265), on a real SQLite `users` table:

- someone else's id in the path (`597843119`, `0131184740`, `1311847400`) — `403 ACCESS_DENIED`, no `users` row added
- a blank path id, `?userId=a&userId=b`, `?userId=`, a body userId that is a number, array, object, `null` or `''` — `400 INVALID_USER_ID`
- a query or body naming someone else next to the own path id — `403`
- the own id — as before (`200`/`201`; until #205 the dashboard insights answered `403 PREMIUM_REQUIRED` to a free user)
- subscription actions and `POST /api/transactions` act for the signed-in user without a body userId; someone else's
  — `403`; a non-string — `400`; the admin grant's non-string target — `400`, not `500`

From `tests/appTokenRoutes.test.ts` (#464), production with `SHORTCUT_CAPTURE_TOKEN` and `SHORTCUT_CAPTURE_OWNER`:

- the six records routes (history, categories, accounts, delete, restore, `PUT`) with the token only — right, wrong,
  empty, with `X-Shortcut-User-Id`, the path off — `401 MISSING_AUTH_HEADER`, nothing changes
- the same six with the owner's initData or session, beside a token too — read and edit as before
- someone else's record with the session — `403`; the two `404 NOT_FOUND` texts the iOS app reads (#282)
- `GET /api/quick-capture/ping`: the right token — `200 { ok: true }`, no user made; wrong, empty or missing, also beside
  initData or a session — `401 INVALID_SHORTCUT_TOKEN`; the path off — `403 SHORTCUT_CAPTURE_DISABLED`;
  `X-Shortcut-User-Id` naming someone else — `403 ACCESS_DENIED`; the general limit by address (100 / 15 minutes)
- `POST /api/transactions`, `PATCH /api/categories/:id`, `POST`/`PATCH /api/accounts`, `GET /api/accounts/:id/operations`,
  `GET /api/export` and others with the token — the same answer as without sign-in
- every route of `buildServer` (read from the routers' stacks) sent with the token only and without it: only the two
  capture routes and the ping answer differently
- the token never in the log

## High-Value Next Route Tests

### FT-022A — Transaction route ownership / validation slice

Status: done.

**Why:** `transactionController.ts` is the largest and riskiest controller. Before splitting/refactoring it, add focused route coverage.

Implemented tests:

- `GET /api/transactions/:id` returns 404 when use case returns `NotFoundError`.
- `GET /api/transactions/:id` fails closed with 403 for non-guest resource without auth (`401` since #271).
- `GET /api/transactions/:id` allows guest-owned resource without auth (closed 2026-10-21; `401` since #271).
- `PUT /api/transactions/:id` rejects empty guest update body with 400 validation and does not call update use cases.

Behavior fix discovered via RED → GREEN:

- Transaction resource-scoped routes used `allowGuestMode`, which requires a `userId` in params/body/query before allowing guest mode. By-id routes only have transaction IDs, so they returned 401 before resource ownership could be checked.
- Updated transaction resource-scoped routes to use `optionalAuth`, matching Budget/Debt resource-scoped route pattern. Controller-level `verifyResourceOwnership` still fails closed for non-guest resources and allows guest-owned resources. (Back to `requireAuth` in #271: no guests since #206, `optionalAuth` removed.)

### FT-022B — Budget/debt raw validation error slices

**Why:** FT-018 found raw `new Error('User ID is required')` branches that map to 500.

Candidate tests:

- direct controller test or minimal router test for missing userId branch
- assert 400 `VALIDATION_ERROR`
- replace raw Error with `ErrorFactory.validation`

### FT-022C — Subscription route validation slice

**Why:** subscription use cases are well-tested, but route input mapping is not.

Candidate tests:

- `POST /api/subscription/check-limit` invalid `limitType` → 400 validation — the route is gone (#320)
- guest subscription status returns free-tier response
- missing `userId` / `limitType` → 400 validation

### FT-022D — User route auth/self-access slice

Status: moot — the user routes were removed in #274 instead (`tests/deadUserRoutes.test.ts`).

**Why:** FT-017 changed user use-case contracts. Route-level auth/self-access behavior should be locked if frontend starts using `/api/users` directly.

Candidate tests:

- authenticated user can get own record
- authenticated user cannot get another telegramId
- missing user maps to 404

## Do Not Add Yet

Avoid broad route test expansion for:

- every dashboard insight endpoint (moot: removed in #205)
- full voice file upload behavior (moot: removed in #221)
- all transaction archive/batch variants (moot: removed in #273)

Those should wait until the relevant controller is actively changed.

## Recommended Order

```text
FT-022A transaction route ownership/validation slice
FT-022B budget/debt raw validation slices
FT-022C subscription route validation slice
FT-024 auth/user resolution boundary matrix
FT-019 controller Result helper refactor after enough route coverage exists
```

Rationale: add route safety net before controller-helper refactors or transaction controller splits.

## Open Decisions

No product decision required for the matrix itself.

Future behavior decisions still need Shukur before implementation:

- subscription limit fail-open vs fail-closed
- voice text-input missing userId default `'1'` (moot: the default went on 2026-10-21, the route in #221)
- transaction/debt accounting semantics
