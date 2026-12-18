# Quick Capture API

> **Status:** describes the **shipped** implementation as of 2026-09-04 (commits `50d84ef` → `03a39a3`), plus the
> iOS Shortcut token from `FT-075`, bound to one owner and allowed in production since `FT-155` (2026-10-27), the
> time of input `capturedAt` from `FT-175` (2026-10-29), the Apple Pay payment route
> `POST /api/quick-capture/payment` from `FT-176` (2026-10-30), and the token's own check
> `GET /api/quick-capture/ping` from #464 (2026-12-02), which also took the token off the six records routes FT-218 had
> opened ([below](#the-token-reads-no-records-464)).
> This document is derived from the code and tests listed under [Source of truth](#source-of-truth), **not** from the
> earlier speculative spec in `docs/archive/hermes/plans/2026-09-02_130400-api-first-quick-actions-spec.md`. Where the old spec and
> the shipped contract disagree, the shipped contract wins; the differences are listed in
> [Planned but not implemented](#planned-but-not-implemented).

Quick Capture is the shared application boundary that turns one line of natural-language text into saved
transactions and a ready-to-render acknowledgement. It is a thin wrapper around the existing text pipeline
(`ProcessTextInputUseCase`) — parsing, the conservative transfer/savings/withdrawal safeguards and persistence all stay
inside that use case. A card payment from Apple Pay comes ready and is not parsed: it has a route of its own,
[Payments](#payments-post-apiquick-capturepayment) (FT-176). A record the iOS app sends ready — a quick chip of a
frequent expense — is not parsed either: [Ready records](#ready-records-post-apiquick-capturerecord) (#655).

---

## Endpoint

```http
POST /api/quick-capture
Content-Type: application/json
```

Mounting: `buildServer()` mounts the router at `/quick-capture`
(`src/delivery/web/express/expressServer.ts`), and `src/index.ts` mounts `buildServer()` under `/api`, so the public
path is `POST /api/quick-capture`. The router is only registered when a `QuickCaptureModule` is passed to
`buildServer()`; `createModules()` always creates one, so the route is present in the normal app.

There are exactly **two** Quick Capture routes on one router: `POST /api/quick-capture` for a phrase and
[`POST /api/quick-capture/payment`](#payments-post-apiquick-capturepayment) for a card payment from Apple Pay
(FT-176). Both have the same auth, rate limit and response. There is no `GET`, no parse/commit split, and no
per-transaction sub-resource.

---

## Auth

Both routes use `allowShortcutCapture` (`src/delivery/web/express/middleware/authMiddleware.ts`): a Shortcut request
goes by its token, anything else through `requireAuth` and `writeAsSignedInUser`. Before both,
`createAllowedUsersMiddleware` in `buildServer` refuses a signed-in user who is not in `ALLOWED_TELEGRAM_IDS`
(`403 ACCESS_NOT_ALLOWED`, FT-153).

| Caller | Requirement |
|---|---|
| Mini App and browser (no guests since Д4, 2026-10-21) | Full `requireAuth`: `Authorization: tma <initData>` (Telegram Mini App initData, HMAC-validated, max age 24 hours — `INIT_DATA_MAX_AGE_SECONDS`, #316) or the browser session (FT-128). The capture is for the **signed-in user**: a body `userId` may be omitted; if sent, it must be that user's Telegram id, otherwise **`403 ACCESS_DENIED`**. |
| Local dev only (`NODE_ENV !== 'production'`) | `X-Dev-User-Id: <telegramId>` header bypasses auth — only for a request from this machine (loopback, no `Cf-Connecting-Ip` / `X-Forwarded-For` / `Forwarded`): never through the `dev:miniapp` tunnel or from the network (`isLocalRequest`, 2026-10-21). The id is read by `telegramIdOf`, as `ALLOWED_TELEGRAM_IDS`: anything but a Telegram id (`123abc`) is `401 INVALID_DEV_USER_ID` (#255) — with `ALLOWED_TELEGRAM_IDS` set, `403 ACCESS_NOT_ALLOWED` comes first (closed access, before any route). A browser session cookie next to it does not count. |
| iPhone Shortcut (production too) | `X-Shortcut-Capture-Token: <SHORTCUT_CAPTURE_TOKEN>`; the capture is for `SHORTCUT_CAPTURE_OWNER`. See [below](#ios-shortcut-capture). |

Notes:

- Authentication runs **before** the handler's own validation: a request that does not sign in gets `401` even if
  `text` is missing.
- In production the way in is valid Telegram `initData`, the browser session, or the Shortcut's capture token, which
  acts only for its owner and only writes (FT-155): since #464 it reads and edits no records. There is no other API
  key.
- Closed access (FT-153): with `ALLOWED_TELEGRAM_IDS` set, a request signed in as anyone else gets **`403
  ACCESS_NOT_ALLOWED`** before the route, and the Shortcut owner must be on the list.
- The owner is the signed-in user (`writeAsSignedInUser`, 2026-10-21): a body `userId` naming anyone else is `403
  ACCESS_DENIED`. Before that the route wrote for whatever `userId` the body named.

### iOS Shortcut capture

An iPhone Shortcut cannot produce Telegram initData, so it proves itself with a capture token bound to one owner
(`allowShortcutCapture`, `src/delivery/web/express/middleware/authMiddleware.ts`; FT-075, owner binding and production
since FT-155, decision 2026-10-26). It works on the live instance with `NODE_ENV=production`, which the API is reachable
on only inside the tailnet.

| Setting | Meaning |
|---|---|
| `SHORTCUT_CAPTURE_TOKEN` | The shared capture token. In production at least **32 characters** (`openssl rand -hex 32`). |
| `SHORTCUT_CAPTURE_OWNER` | The Telegram user id every capture by the token is written for. Must be in `ALLOWED_TELEGRAM_IDS` (FT-153). Compared as a number, like the list: `0900000143` is `900000143`. |

| Header | Required | Meaning |
|---|---|---|
| `X-Shortcut-Capture-Token` | in production always; outside production when `SHORTCUT_CAPTURE_TOKEN` is set | Must equal `SHORTCUT_CAPTURE_TOKEN`, compared in constant time (SHA-256 of both, then `timingSafeEqual`). |
| `X-Shortcut-User-Id` | no, once `SHORTCUT_CAPTURE_OWNER` is set | If sent, must name the owner, else **`403 ACCESS_DENIED`**: the token holder cannot choose whom to write for. Outside production without an owner it names the owner, as before FT-155. |

A request is a Shortcut request when it carries `X-Shortcut-Capture-Token` (even empty) or a non-blank
`X-Shortcut-User-Id`. Then, in this order:

1. The path is off → **`403 SHORTCUT_CAPTURE_DISABLED`**. In production it is on only with a token of 32+ characters
   and an owner on `ALLOWED_TELEGRAM_IDS`; with neither set the Shortcut is simply off. A half or wrong setting (short
   token, one without the other, an owner that is not an id or not on the list) **stops the start**
   (`AppConfig.validate`), so it shows up when the server is restarted, not later on the phone. Refused loudly, never
   silently ignored, so a misconfigured Shortcut cannot fall through to another auth path.
2. Outside production, no token configured and the request is not from this machine (the tunnel, the Wi-Fi) →
   **`403 SHORTCUT_CAPTURE_TOKEN_REQUIRED`** (2026-10-21). In production the token is always configured.
3. The token header is missing, empty or wrong → **`401 INVALID_SHORTCUT_TOKEN`**. Checked before anything about the
   owner, so an answer to a wrong token tells nothing about the owner or the list.
4. `X-Shortcut-User-Id` names someone else (or is not a Telegram id) → **`403 ACCESS_DENIED`**. Outside production with
   neither an owner nor the header → **`403 SHORTCUT_OWNER_REQUIRED`**.
5. The owner is not in `ALLOWED_TELEGRAM_IDS` → **`403 ACCESS_NOT_ALLOWED`** (FT-153; in production the start already
   refused such an owner).
6. Otherwise `req.body.userId` is **overridden** with the owner and `req.body.source` is **forced** to `ios_shortcut`, so
   the Shortcut body only has to carry `text` (and, best, a `clientId`). A `userId`/`source` in the body is ignored.
   A payment's records are `apple_pay` all the same: its route sets the source itself.

A request with neither header changes nothing: it signs in through `requireAuth` exactly as before, so the Mini App path
is unaffected. `X-Dev-User-Id` never counts in production, also not next to a Shortcut token: the record is the owner's.

`req.telegramUser` is deliberately **not** fabricated for a capture — it needs only the owner in the body, so
`verifyOwnership`/`requireAdmin` stay fail-closed if they are ever added to this route. Since #464 the token signs
nobody in anywhere ([below](#the-token-reads-no-records-464)).

```bash
# the live instance, from a device in the tailnet
curl -sS -X POST https://<pc>.<tailnet>.ts.net/api/quick-capture \
  -H 'Content-Type: application/json' \
  -H 'X-Shortcut-Capture-Token: <SHORTCUT_CAPTURE_TOKEN>' \
  -d '{"text":"такси 18к","clientId":"<one id per capture>","capturedAt":"2026-10-27T09:15:00+05:00"}'

# outside production, from this machine, without a token
curl -sS -X POST http://localhost:3000/api/quick-capture \
  -H 'Content-Type: application/json' \
  -H 'X-Shortcut-User-Id: <TELEGRAM_ID>' \
  -d '{"text":"такси 18к"}'
```

The response is the ordinary Quick Capture envelope with `data.source: "ios_shortcut"`.

**Repeats.** A `clientId` makes a retry safe: the same `clientId` from the same owner answers with the records of the
first capture (`repeated: true`) and writes nothing (FT-106). Without it every run is a new record.

**Revoking the token.** Put a new value in `SHORTCUT_CAPTURE_TOKEN` in `.env.local` and restart the service; the old
token stops working at once (the server keeps only the current value). Then put the new token into the Shortcut.

What it still is not (decision 2026-10-26: one owner, the API only in the tailnet):

- One token per server, not per user or device: no issuance, expiry or audit trail. Anyone holding the token writes
  for the owner; it reads and edits nothing (since #464; from FT-218 until then it also read and edited the owner's
  records). The iOS app keeps it in Keychain; a Shortcut keeps it in plain text on the phone.
- The rate limit is still the shared per-IP AI limiter (see below); there is no separate budget for the Shortcut.

### Checking the token: `GET /api/quick-capture/ping` (#464)

«Проверить связь» in the iOS app settings asks whether the server takes a token, without writing or reading anything:

| Request | Answer |
|---|---|
| `GET /api/quick-capture/ping` with `X-Shortcut-Capture-Token` (and optionally `X-Shortcut-User-Id`) | `200 {"success":true,"data":{"ok":true},"timestamp":…}` — nothing else |

- **The same steps as a capture** — steps 1–5 [above](#ios-shortcut-capture), one function for both
  (`shortcutOwnerOrRefuse`, the route's `requireShortcutToken`): `403 SHORTCUT_CAPTURE_DISABLED`, outside production
  `403 SHORTCUT_CAPTURE_TOKEN_REQUIRED`, `401 INVALID_SHORTCUT_TOKEN`, `403 ACCESS_DENIED` / `SHORTCUT_OWNER_REQUIRED`,
  `403 ACCESS_NOT_ALLOWED`.
- **Only the token counts.** A request without the token header is `401 INVALID_SHORTCUT_TOKEN` too; initData or the
  session cookie sign nobody in here. The route reads no record, and without `X-App-Signature-Expires` it makes no
  user; with the header the owner's user is made if there is none and the date is kept, as for a capture (below).
- **Limits.** Not the AI limiter of the capture routes and no budget of its own: the general limiter, whose one counter
  the API's routes share. The app's ping carries only the token — no sign-in — so it counts against its address: 100
  requests per 15 minutes for everything sent from that address without sign-in, the ping included.
- **Signature date.** A ping that carries `X-App-Signature-Expires` keeps it as a capture does
  ([below](#the-apps-signature-date-450)); the app does not send it there today.

### The token reads no records (#464)

From FT-218 (2026-10-31) to #464 the same token also signed in as the owner on six routes the iOS app read and edited
records with: `GET /api/transactions`, `GET /api/categories`, `GET /api/accounts`, `DELETE /api/transactions/:id`,
`POST /api/transactions/:id/restore`, `PUT /api/transactions/:id`. Since #454 the app reads and edits records with the
session of the sign-in through the bot, as the browser does (`docs/pastel/api.md`, «Вход в браузере через бота»), so
#464 took the token off these routes: a leaked token no longer reads or edits anything.

- The six routes sign in as every other route: initData, the session cookie, `X-Dev-User-Id` from this machine outside
  production. The Shortcut headers are not read there: a token alone gets the answer of a request without sign-in,
  `401 MISSING_AUTH_HEADER`; a token next to initData or a session changes nothing.
- **Older iOS builds** (before #454) read «Записи» with the token only: against a server with #464 the tab gets `401`
  and shows no records until the app is updated and signed in. Their capture, payments and the commands keep working.
  Their «Проверить связь» asked `GET /api/categories` and now says the token was not taken, though the capture takes it.
- The answers the app reads on these routes — `403` for someone else's record, the two `404 NOT_FOUND` texts
  «Transaction not found…» and «Category not found…» (#282) — are unchanged; `tests/appTokenRoutes.test.ts` pins them
  with the session. Since #359 the two 404s also carry `error.context.resource` (`transaction`, `category`), which the
  app reads first; builds before it read the start of the message, so the message stays as it was
  ([`pastel/api.md`](pastel/api.md#ошибки), «Ошибки»).

### The app's signature date (#450)

The iOS build is signed with a free Apple ID and lives 7 days; after that it does not start, and Apple Pay payments are
lost without a word (#449). So the app tells the server when its signature ends, and the bot reminds the owner the day
before.

| Header | Sent by | Meaning |
|---|---|---|
| `X-App-Signature-Expires` | the iOS app, with every request that carries its token: both capture routes (phrases, Apple Pay payments, the commands); not «Проверить связь». Since #454 «Записи» go with the session of the sign-in through the bot, not the token, and carry no date | `ExpirationDate` of the build's `embedded.mobileprovision`, ISO 8601 with a zone — `2026-12-09T10:15:00Z`. A build without the file (the simulator, the App Store) sends no header |

- **Only with the token.** The date is kept for `SHORTCUT_CAPTURE_OWNER` once the token is accepted
  (`shortcutOwnerOrRefuse` marks `req.appTokenOwner`); next to initData, the session cookie or a refused token the header
  is ignored. It is read after the answer has gone (`createAppSignatureMiddleware`, `res` `finish`), so it never changes
  the answer: a capture refused for its body still keeps a valid date.
- **A wrong date is ignored, not refused** — the record matters more. Not RFC 3339 with seconds and a zone, a day that
  does not exist, two headers joined, more than 30 days past or more than two years ahead (`APP_SIGNATURE_LIMITS`): a
  `warn` in the log without the value, and the request goes on as without the header. A failed write is logged too.
- **Where it is kept.** `app_signatures` — one row per user, `expires_at` and `updated_at` (migration
  `AppSignatures1762800000000`); the same date is not written again, as every request of the app carries it. Not a
  setting: `GET /api/settings` does not show it.
- **The reminder.** The day before the signature ends, from 10:00 on Tashkent's clock, the bot writes to the token's
  owner «Подпись Kapelka на iPhone истекает завтра в 15:15» — once per date (`notifications_log`, `kind =
  'app_signature'`, the period is the date), by the delivery rules of the other notices: tried again while its day
  lasts, a day the bot missed kept failed the next day, nothing sent late (`AppSignatureNotifier`, FT-164, FT-173).
  Only with `SHORTCUT_CAPTURE_TOKEN` and `SHORTCUT_CAPTURE_OWNER` set.

### User id resolution

When a `UserModule` is wired (it is, in `buildServer`), `userId` goes through
`resolveUserIdToUUID()` (`src/shared/application/helpers/userIdResolver.ts`). The `userId` is the one the auth
middleware set — the signed-in user's or the Shortcut owner's Telegram id — so in practice it is always a Telegram id.

- UUID v4 → passed through, in lower case: ids are stored so and looked up exactly (#230)
- a Telegram id → resolved into the user's UUID, creating the user on first contact. It is read by `telegramIdOf`,
  the rule of `ALLOWED_TELEGRAM_IDS` and `SHORTCUT_CAPTURE_OWNER` (#230): a positive whole number below 2^53, spaces
  around it are fine, and leading zeros name the same user — `0597843119` is `597843119`
- anything else — `abc`, `-5`, `1.5`, `0`, an old `guest_*` id (#206), a number from 2^53 on — is a `ValidationError`
  (`400 VALIDATION_ERROR`) and creates no user (#224, #230)
- a lookup that fails — the database is busy, the disk — is **fail-closed** (#315): `500 INTERNAL_ERROR` with the
  message `The user could not be looked up, send it again`, for a phrase and for a payment alike. Nothing is parsed or
  written, and the same `clientId` sent again writes the capture once, for the user. Before #315 the capture went on
  under the Telegram id itself: a record with `userId` of no user, which no screen and no total reads. A user who is
  not there yet is not a failure — the Telegram id creates them, as above

---

## Rate limiting

`aiRateLimiter` is applied to the whole router: **20 requests per 15 minutes, keyed by IP**, responding `429` with
`{"success": false, "error": "...", "code": "AI_RATE_LIMIT_EXCEEDED"}`. A payment counts too, also one whose category
needs no AI: the limiter runs before the route.

Each person also has a **daily limit of AI readings** (`AI_DAILY_LIMIT`, 100 by default, #770): a phrase the AI reads,
a voice, a payment merchant, a question each count one; a phrase read without the AI does not. Over it the answer is
`429` with `Retry-After` (seconds until midnight in Tashkent) and `{"success": false, "error": {"code": "AI_DAILY_LIMIT",
"context": {"limit": 100}, …}}`; a payment is written to «Другое» instead, as when the AI fails.

Caveat: `aiRateLimiter` is a **single shared middleware instance**. Until #221 the web voice routes `/api/voice/*`
shared its 20-request budget; they are gone, and `/api/quick-capture` with `/payment` is the only router behind it. It
is per-IP, not per-user, so several users behind one NAT/tunnel share one budget. The limiter runs **before** auth and validation,
so even rejected requests consume budget.

---

## Request

```json
{
  "text": "такси 18к",
  "source": "miniapp"
}
```

| Field | Type | Required | Behavior |
|---|---|---|---|
| `text` | `string` | yes | Must be a non-empty string with non-whitespace content. Max **2000 characters** (checked on the raw string, before trimming). Trimmed before parsing; the trimmed value is echoed back as `data.text`. |
| `userId` | `string` | no | The signed-in user's Telegram id, if sent at all (the Mini App still sends it); someone else's is `403 ACCESS_DENIED`, a value that is not one non-blank string is `400 INVALID_USER_ID` (FT-162). The owner is always the signed-in user. |
| `userName` | `string` | no | Accepted and ignored: no record stores a name, so it left the capture path (#438). |
| `source` | `"telegram" \| "miniapp" \| "ios_shortcut"` | no | Validated against the enum and echoed back. Since FT-103 it is **stored on every created record** (`transactions.source`); without it the records get `miniapp`. |
| `clientId` | `string` | no | FT-106. The client's id for this capture: letters, digits and `-`, up to 64. A repeat returns the records of the first capture (`repeated: true`) without parsing again; see [docs/pastel/api.md](pastel/api.md#повтор-из-офлайн-очереди-ft-106). |
| `capturedAt` | `string` | no | FT-175. When the phrase was typed on the phone: ISO 8601 with seconds and a time zone, `2026-10-27T09:15:00+05:00` or `2026-10-27T04:15:00.250Z`. The records are dated by that day, «вчера» is the day before it. `null` is the same as absent. See [Time of input](#time-of-input-capturedat). |

Unknown extra fields are ignored (the handler destructures only the six fields above).

Validation order inside the handler: `text` present/non-blank → `text` length → `source` enum → `clientId` format →
`capturedAt` format. The limits of `capturedAt` are checked by the service, after a repeat of the `clientId` is answered.

---

## Time of input (`capturedAt`)

A phrase from the iOS app's offline queue (FT-161) reaches the server hours or days after it was typed. With
`capturedAt` the server counts the day from the time of input, not from the time of the request
(`src/modules/quickCapture/domain/capturedAt.ts`, decisions of FT-175). The bot dates a Telegram message by the time it was
sent, but without these limits (FT-182, [Telegram uses the same boundary](#telegram-uses-the-same-boundary)).

- **The day of input** is that moment's day **on the user's calendar** — Tashkent for every user now, the zone every
  record date is kept in (`toDateOnly` on create, `DEFAULT_TIME_ZONE`). The zone written in `capturedAt` only fixes the
  moment, it does not choose the day: JavaScript's `toISOString()` and many iOS formatters write UTC (`…Z`), and a
  phrase sent to the bot or typed in the Mini App at the same moment must land on the same day. On a trip the record
  still lands on the Tashkent day, as it does through the bot. `users.timezone` is read by nothing since #275 — the
  bot's summaries, `/today` and the login question take `DEFAULT_TIME_ZONE` too; when users get a zone of their own,
  the day of input and `toDateOnly` move to it together.
- **The fast paths** (`такси 18к`, `перевел 500к на Alif`, `зарплата 5 млн`) write the record on the day of input;
  «сегодня», «вчера», «позавчера» (also `bugun`, `kecha`, `today`, `yesterday`) in the phrase move it back 0, 1 or
  2 days and leave the record's note with the comma, dash or brackets next to them
  (`src/modules/voiceProcessing/domain/phraseDay.ts`). A phrase that names any other day goes to the AI: a weekday
  («в понедельник», «в пн», `monday`, `dushanba`), «завтра» (`tomorrow`, `ertaga`), «неделю назад», «на прошлой
  неделе» (`last week`, `o'tgan hafta`), «вчерашний», «на днях», «в выходные». A month alone does not: «аренда на ноябрь» is a period, and
  «5 ноября» holds a second number, which sends the phrase to the AI anyway.
- **The AI** is told the day of input with its weekday and the 7 days up to it («Сегодня 2026-10-27, вторник.
  Последние 7 дней: вторник 2026-10-27, понедельник 2026-10-26, …») and counts «вчера», a weekday and the rest from
  it; a record it gives no date gets the day of input. The list is there because the model miscounted weekdays from
  the date alone (`gpt-4.1-mini`: «в понедельник» typed on Tuesday the 27th came back as Sunday the 25th).
- **Ahead of the server** the phone's time is trusted **up to 24 hours**: up to 5 minutes quietly (the clocks drift
  a little), further with a warning in the log. A phrase is not typed after it arrives, so one of the clocks is wrong,
  and the one known to be wrong is the PC's: in WSL it lags after a sleep, by hours. The PC woke at 08:00, WSL still
  says yesterday 23:30 — a phrase typed at 07:30 is today's, as the phone says; dated by the server it would land
  yesterday, refused it would turn every capture from the phone into an error. **More than 24 hours ahead** the phone's
  clock is the wrong one: the capture is dated by the server's clock («now»), with a warning.
- **Older than 30 days — `400 VALIDATION_ERROR`, nothing written**, not «now». 30 days is longer than the queue waits
  while the PC is off, and an older record would land in a month already summed up and audited; such a time is a wrong
  phone clock or a stuck record, and «now» would put the record on a silently wrong day. The iOS app keeps a refused
  record on the phone with its text and the error (FT-161: «400 — ошибка у записи, больше не уходит»), so it can be
  written again by hand. A malformed value is `400` too.
- **A repeat** of a `clientId` is answered with the first records **whatever its `capturedAt`** — another time, one
  older than 30 days, none: the limits are checked only for a capture that is about to be parsed, so a record written
  once is never refused on a retry.
- **Without `capturedAt`** the day of input is the server's today on the user's calendar, as before. One fix applies
  to every capture: «today» used to be the UTC day (`new Date().toISOString()`), so from 00:00 to 05:00 in Tashkent the
  AI was told yesterday and the fast paths wrote yesterday's date (FT-175); it is now the Tashkent day, in the
  response's `ack` («Сегодня») too. The bot words its confirmation itself (`recordMessageView.ts`) and already counted
  in Tashkent.

---

## Payments (`POST /api/quick-capture/payment`)

A card payment the iOS app gets from the Wallet automation «Транзакция» (FT-179) comes already split: amount,
currency, merchant, card. It is sent as fields and written as it came, not as a phrase: the text pipeline reads a bare
number under 1000 in сум as thousands («500» → 500 000 сум, `amountReply.ts`, `captureMoney.ts`), and the digits of a
merchant («KORZINKA 24») would be taken for the amount (decision 2026-10-29, FT-161). Only the category is chosen.

```http
POST /api/quick-capture/payment
Content-Type: application/json
X-Shortcut-Capture-Token: <SHORTCUT_CAPTURE_TOKEN>
```

### Decisions (FT-176)

| Question | Decision | Why |
|---|---|---|
| Route | A separate `POST /api/quick-capture/payment` on the same router | A payment has no `text`, and its fields have rules of their own. One route taking either `text` or a payment object would need a rule for a body with both and would change the errors of the phrase route the Mini App and the bot rely on. On the same router the payment gets the same token, owner, rate limit and response without new code; the phone's queue knows the kind of each record and picks the path. |
| Amount | A decimal string of major units with a dot: `"25000"`, `"4.50"` | Wallet shows a payment in major units («25 000 сум», «$4.50»), so the client sends it without arithmetic: minor units are a factor of 100 to get wrong, and libraries disagree on them for UZS (ISO 4217 says 2 decimals, cash practice 0; the server counts 100 per unit for both currencies). A string is exact, a JSON number need not be: Swift's `JSONEncoder` writes a `Decimal` through `Double` (`3.133` can come out `3.1330000000000004`). What exactly Wallet gives is learned only in FT-179; whatever it is, the client brings it to this strict format and the server never guesses. |
| Merchant | In `merchant`, and as the record's note (`description`) | `merchant` is where every record keeps it and what search reads (`search_text`); the note is what the list and the ack show. A category correction of a payment teaches its whole merchant, not its words: the Mini App sends only `categoryId`, and the server takes the merchant and the parse's category from the stored record (FT-184, [Learning System Integration](knowledge-base/07-data-flow/voice-to-transaction.md#learning-system-integration)). The next payment with the same `merchantKey` (folded words without digits and without a legal form: «ZZQX 77» = «ZZQX 78», «YTT X» = «X», FT-208) gets that category without the AI. A payment without a merchant stores no `originalText` and teaches nothing. |
| `source` | `apple_pay`, a new value, set by the server | The list, and later a duplicate check, can tell a payment Wallet sent from a phrase typed for the same purchase (FT-161: «оплату через Apple Pay голосом не повторять»). The phrase route keeps `ios_shortcut`; a phrase cannot claim `apple_pay`, it is not a `CaptureSource`. |
| `clientId` | Required | A payment is always sent from the phone's queue, which repeats it until it gets an answer; without an id a lost answer is a second record. |

### Payment request

```json
{
  "amount": "25000",
  "currency": "UZS",
  "merchant": "KORZINKA 24",
  "accountName": "Humo",
  "clientId": "0b7e7c1e-5d1a-4f0e-9a3c-2f6d8b1c4e77",
  "capturedAt": "2026-10-30T13:42:10+05:00"
}
```

| Field | Type | Required | Behavior |
|---|---|---|---|
| `amount` | `string` | yes, unless `pendingReason` | Major units: digits with an optional dot and one or two decimals — `"25000"`, `"25000.00"`, `"4.5"`, `"4.50"`, `"0.99"`. No sign, spaces, grouping, comma, exponent, currency or leading zero. A third decimal is refused, not rounded. Never read as thousands: `"500"` with `UZS` is 500 сум. Сумы are whole (FT-185, design-system «В сумах дробей нет»): with `UZS` the tiyin round to the nearest сум, half up — `"1234.50"` is 1 235 сум, `"28000.00"` 28 000, and `"0.49"` rounds to nothing and is refused; dollars keep their cents. At least 0.01 (in сум, 0.50 after rounding) and at most 1 000 000 000, the limit of every record. A JSON number is refused. |
| `currency` | `"UZS" \| "USD"` | yes, unless `pendingReason` | Exactly these, upper case. Another currency is refused; the app does not send it and shows it in its list (FT-179). |
| `merchant` | `string` | no | As Wallet names it, up to 200 characters once runs of spaces are made one. Chooses the category. Blank or `null` is none. |
| `accountName` | `string` | no | The Kapelka account the phone maps the card to (FT-179 settings), up to 100 characters. Blank or `null` is none. |
| `clientId` | `string` | **yes** | One per payment, the same on every retry: letters, digits and `-`, up to 64 (a UUID). |
| `capturedAt` | `string` | no — send it | When the payment was made (the automation ran), in the format of [Time of input](#time-of-input-capturedat). The record is dated by its Tashkent day, with the same limits: older than 30 days — `400`, more than 24 hours ahead — the server's day. Without it — the server's today. |
| `pendingReason` | `"no_amount" \| "foreign_currency"` | no | #986: there is no amount to write. `no_amount` — Wallet gave 0 or nothing (the Shortcut ran before the bank's data: a shop or an Express Transit tap, metro and bus, alike); `foreign_currency` — Wallet's amount is in a currency the card does not hold. The record is written with **0 сум**, `needsReview: true`, on the card's account, and its note says why and when: «Apple Pay не прислал сумму · 09:47», «Валюта не UZS: 12,50 EUR · 09:47» (Tashkent time of `capturedAt`). `amount` must then be absent or `"0"`, `currency` is ignored. The commit of a statement writes the bank's row of that moment over it (`guessedFare.ts`). Any other value — `400`. |
| `walletAmount` | `string` | no | With `foreign_currency`: Wallet's amount as text, «12,50 EUR», up to 40 characters, for the note. |
| `needsReview` | `boolean` | no | `true` — the phone chose the amount, not Wallet. Until #986 the app sent it for an Express Transit tap written with the fare from its settings and the merchant «Проезд»; now such a tap comes with `pendingReason`. The record awaits review («Проверить») whatever its account. `false`, `null` or absent — as usual. Any other value is refused: `needsReview must be true or false`. |
| `userName` | `string` | no | Accepted, not stored: no record keeps a name (#438). |

`userId`, `source` and `text` in the body are ignored: the owner comes from auth (a Shortcut token writes for
`SHORTCUT_CAPTURE_OWNER`), the source is always `apple_pay`. Unknown fields are ignored.

With `pendingReason`: `pendingReason` → `amount` (absent or `"0"`) → `walletAmount` → `merchant` → … as below.
Validation order otherwise: `amount` format → `amount` range → `currency` → `merchant` → `accountName` → `clientId` →
`capturedAt` format → `needsReview`. The limits of `capturedAt` are checked after a repeat of the `clientId` is answered.

### What is written

One expense (`type` and `semanticType` `expense`), through the same `CreateTransactionUseCase` as every record
(`RecordPaymentUseCase`, `src/modules/voiceProcessing/application/recordPayment.ts`):

- **Amount and currency** as sent, сум in whole сум (`"1234.50"` UZS is 1 235); never read as thousands, no `thousands` assumption.
- **Day** — the day of `capturedAt` on the user's calendar (Tashkent), else the server's today.
- **Category** — by the merchant; the first step that finds one category decides:
  0. the visible starter category a correction tied **exactly this merchant** to (FT-184: `merchantKey`, folded words
     without digits; one correction is enough, the latest one decides);

  then the rule of the simple phrase (FT-138, FT-143, `categoryNamedBy`):
  1. the user's visible expense category whose name is the whole merchant;
  2. the one category whose name or dictionary word stands among the merchant's words («EVOS CHILONZOR» → «Кафе»);
  3. the one category learned words tie to for sure (FT-138: learned patterns, `data/patterns.json` and its seed; FT-184:
     words phrase corrections taught at least twice). A payment correction adds no words: it teaches its merchant
     (step 0);
  4. otherwise the AI chooses **only the category** (`categoryOfMerchant`): it is told the merchant, the user's visible
     expense categories and the learned patterns, and answers with one name; a name the user has no visible category
     of is «Другое»;
  5. no merchant, or the AI fails (timeout, error, an answer that is not JSON) — «Другое»; the payment is written all
     the same.

  A category of steps 4–5 is a guess: the assumption `{ "kind": "category", "name": … }` and «?» in the ack
  («Продукты?»), unless the merchant's words name it after all. Steps 0–3 are not guesses. The category never sets
  `needsReview`.
- **Account** — the visible account in the payment's currency whose **whole name is `accountName`**, compared without
  case, «ё» and spaces around (`accountNameKey`). Only the whole name counts, not a name that stands in it as in a
  phrase (FT-103): the iOS app picks the account from the server's list (#415) and keeps its id, but sends its name,
  not the id. A rename reaches the card when the app reads the list again (`CardAccountChoice.resolve`, «renamed»);
  until then the name it sends is the old one, and a name typed by hand while the list was away may be wrong, so
  «Humo Black» is not «Humo» and «Visa карта» is not «Карта». Then the assumption `{ "kind": "account", "reason": "hint" }`.
  Otherwise — no `accountName`, an unknown, longer, hidden one, or one in another currency — the account a phrase
  without an account word gets (for dollars a dollar account, else the default), the assumption `"reason": "default"`
  and **`needsReview: true`**. Dollars without a dollar account stay dollars on the default account with
  `{ "kind": "currency", "reason": "no_usd_account" }` (FT-103).
- **«Проверить» (#920)** — `needsReview: true` also when the category is a guess (the AI's or «Другое»). The user's
  records without «!» teach it: a payment at a merchant (`merchantKey`) where the newest such record is takes its
  category, sure; a payment the same as one of them — merchant, account, amount, category and currency — comes with
  `needsReview: false` whatever else would flag it (the account by default), except dollars on a сум account and the
  fare the phone chose (`needsReview: true` in the request, #982): Wallet gave it no merchant and no amount, so a shop
  tap whose data Wallet had not yet got looks the same as the metro — it asks every time.
- **Merchant** in `merchant`; the note (`description`) is the merchant, or «Оплата Apple Pay» without one;
  `originalText` is the merchant, and without one it is empty — the note is the server's words, not the payment's, and
  a correction must not teach them (FT-184); `originalParsing` holds the category the record went to (not the AI's raw name) and its id (`categoryId`, FT-184: what
  a later correction is compared with); `source: "apple_pay"`;
  `clientId` as sent.

### Payment response

The same envelope and [`QuickCaptureResult`](#data--quickcaptureresult) as a phrase, with one record:

- `source: "apple_pay"` — on a repeat, the source of the record found (`ios_shortcut` when the `clientId` was a
  phrase's); `text` — the merchant as written, `""` without one.
- `status` — `saved`, or `needs_review` when the account is not the card's or dollars landed on a сум account. Never
  `no_transaction`: a payment is written or refused.
- `ack` — `Записал` / `Нужно проверить`; `summary` like `KORZINKA 24 · 25 000 сум · Продукты?`; `details` `Сегодня` or
  the day. The iOS app words its notice from `records`; `ack.summary` only when the answer has no records (a server
  before FT-255), and then the payment's own line if the summary is empty ([`ack`](#ack)).
- `repeated: true` on a repeat of the `clientId`: the first record, nothing written, no AI call, whatever the repeat's
  fields. A repeat is told by the `clientId` of **any** record of the user — a phrase's, a payment's, one from
  `POST /api/transactions` (FT-106): the ids share one space, so the app must not reuse one.

An unknown merchant, the card's account named — answered on a test server with the real AI (2026-10-30):

```bash
curl -sS -X POST https://<pc>.<tailnet>.ts.net/api/quick-capture/payment \
  -H 'Content-Type: application/json' \
  -H 'X-Shortcut-Capture-Token: <SHORTCUT_CAPTURE_TOKEN>' \
  -d '{"amount":"25000","currency":"UZS","merchant":"KORZINKA 24","accountName":"Карта","clientId":"<one id per payment>","capturedAt":"2026-10-29T21:40:00+05:00"}'
```

```json
{
  "success": true,
  "data": {
    "status": "saved",
    "text": "KORZINKA 24",
    "source": "apple_pay",
    "transactions": [
      {
        "id": "ff1a09d9-b1d4-410a-9f8f-10f872ab580a",
        "amount": 25000,
        "amountMinor": 2500000,
        "currency": "UZS",
        "accountId": "…",
        "accountName": "Карта",
        "assumptions": [
          { "kind": "category", "name": "Продукты" },
          { "kind": "account", "name": "Карта", "reason": "hint" }
        ],
        "type": "expense",
        "semanticType": "expense",
        "category": "Продукты",
        "categoryId": "…",
        "description": "KORZINKA 24",
        "merchant": "KORZINKA 24",
        "date": "2026-10-29",
        "needsReview": false,
        "countsAsRealExpense": true
      }
    ],
    "debts": [],
    "ack": { "title": "Записал", "summary": "KORZINKA 24 · 25 000 сум · Продукты?", "details": "2026-10-29", "actions": ["edit", "delete"] },
    "review": { "reasons": [] }
  },
  "message": "Quick capture processed",
  "timestamp": "2026-10-30T05:52:43.110Z"
}
```

The same server, other payments: `"500"` `UZS` at `EVOS` without `accountName` — 500 сум in «Кафе» (the dictionary, no
AI), on «Карта» with `reason: default`, `needs_review`; `"4.50"` `USD` at `APPLE.COM/BILL` — 4,50 USD in «Другое?» on
the сум account with `no_usd_account`, `needs_review`; `OXYMED APTEKA` — «Здоровье?» by the AI. A repeat of the
`clientId` answers with the same record and `"repeated": true`; its ack has no «?», since assumptions are not stored
(FT-106).

### Payment errors

The errors of [the phrase route](#errors) — auth, rate limit, `INVALID_JSON`, `INVALID_USER_ID` — and these, all
`400 VALIDATION_ERROR` with the field in `error.context.field`. A refused payment writes nothing and calls no AI, but
it still counts against the AI limit: the limiter runs before validation.

| `context.field` | `message` | Cause |
|---|---|---|
| `amount` | `amount must be a decimal string of сум or dollars with a dot, like "25000" or "4.50"` | Missing, a number, another format |
| `amount` | `Amount must be at least 0.01` · `Amount must be no more than 1,000,000,000` | Zero, or above the limit of a record |
| `currency` | `currency must be UZS or USD` | Missing, another currency, lower case |
| `merchant` | `merchant must be a string of up to 200 characters` | Not a string, or longer |
| `accountName` | `accountName must be a string of up to 100 characters` | Not a string, or longer |
| `clientId` | `clientId is required for a payment: up to 64 letters, digits or «-»` | Missing, or another format |
| `capturedAt` | `capturedAt must be an ISO 8601 time with seconds and a time zone, …` · `capturedAt is older than 30 days` | As for a phrase; the age not for a repeat |
| `accountId` | `No visible account to record into` | Every account of the user is hidden |

A database that fails the write (busy, the disk) answers `500 INTERNAL_ERROR` with the message `Failed to create
transaction` and no `context`, and writes nothing (#270; before it was `422 BUSINESS_LOGIC_ERROR`, which the iOS queue
also sent again). Sent again with the same `clientId`, the payment is written once. The same `500 INTERNAL_ERROR`
answers a user lookup that failed, with the message `The user could not be looked up, send it again` (#315,
[User id resolution](#user-id-resolution)): nothing is written, and the queue sends the payment again.

For the queue of FT-161: `400` — an error at the record, it is not sent again; `401`/`403` — stop, «проверьте токен»;
`429`, `5xx`, no network — later, with the same `clientId` and `capturedAt`.

### For the iOS client (FT-179)

- **Amount.** Bring Wallet's value to the strict string with a dot and at most two decimals. Wallet gives Shukur's TBC
  card «28 000,00 UZS»: non-breaking spaces between thousands, a comma before the decimals, the code after the number
  (its notice, 2026-10-30). Since #398 the automation hands the amount to the app as a number, which Shortcuts make a
  `Double`: the app rounds it to the cent through `Decimal` and writes the string from integers, always with two
  decimals (`WalletAmount.read(number:code:)`, `ios/Kapelka/Payments/`; `WalletNumberTests`). The old text field is
  still rewritten as text, never through `Double` (`WalletAmountTests` pins «28 000,00 UZS» to `"28000.00"` `UZS`).
  The contract is the same either way.
- **Currency.** Wallet's code or symbol → `UZS` or `USD`; anything else stays on the phone and is shown, not sent.
- **Account.** The name from the card → account mapping in the settings, chosen there from the server's accounts
  since #415 (a field to type it in when the list cannot be read): the server compares it with the account's whole
  name (case, «ё» and spaces around aside), so it must be the account's name as it is in Kapelka. A wrong or stale name is not an error — the payment lands on the default account with «проверить счёт». An
  unmapped card sends no `accountName`.
- **Queue.** `clientId` and `capturedAt` are fixed when the payment lands in the queue and sent unchanged on every
  retry. A `clientId` is unique among all the owner's records, phrases too.
- **Limit.** Every request counts against the shared AI limit — 20 per 15 minutes for the address, and behind
  `tailscale serve` all requests come from `127.0.0.1`, the Mini App's too; `400` answers count as well. After a long
  time offline the queue sends one by one and on `429` waits for `Retry-After`; the rest go in the next 15 minutes.
- **Timeout.** A payment whose category goes to the AI waits for it: up to `OPENAI_TIMEOUT_MS` (20 s) and one retry,
  so the worst answer comes after about 40 s. The client's request timeout must be longer — 60 s; a timeout is
  «later», and the repeat with the same `clientId` writes nothing new.

## Ready records (`POST /api/quick-capture/record`)

A record the iOS app sends ready (#655): a quick chip of a frequent expense («Кофе 25 000» over the field «Записать…»)
and, with #663, «Повторить» of a record. Every field is the user's own choice from the copy on the phone, so the record
is written exactly as it came — no parser, no category guess, no AI call. The same token, owner, AI limit, `clientId`
repeats and `capturedAt` rules as a phrase and a payment; the records are `ios_shortcut`, set by the server.

### Request

| Field | | |
|---|---|---|
| `amountMinor` | required | A whole number of minor units: `2500000` for 25 000 сум, `450` for $4.50. Сумы are rounded to whole сум (FT-185); 1…1 000 000 000. |
| `currency` | required | `UZS` or `USD`. |
| `type` | optional | `expense` (default) or `income`. `semanticType` is the same. |
| `categoryId` | required | The user's category, hidden ones too: it was chosen, not guessed. |
| `note` | optional | Up to 200 characters; runs of spaces made one. The record's `description`. |
| `merchant` | optional | Up to 200 characters; runs of spaces made one, blank is none. «Повторить» (#663) sends the merchant of the record it repeats — «KORZINKA 24» of an Apple Pay payment; a chip sends none. |
| `accountId` | optional | The user's account; without it the default account of the currency. |
| `clientId` | required | As for a payment: the queue repeats the record until it gets an answer. |
| `capturedAt` | optional | The moment of the tap; the record is dated by its day (FT-175). |
| `date` | optional | `YYYY-MM-DD` (#720): the record's day, over `capturedAt` and without its limits — a part of a record split on the phone keeps that record's day. |

`needsReview` is `false`: nothing was assumed. The answer is the same `QuickCaptureResult` as a phrase's (`status:
saved`, `text` — the note); a repeat of a `clientId` answers with the record the first one wrote, `repeated: true`.

### Errors

`400 VALIDATION_ERROR` with `context.field` for each field above, in that order, and for a `categoryId` or `accountId`
that is not the user's any more (deleted since the phone saw it) — `400`, not `404`: the phone's queue refuses a record
on `400` once, and sends anything else again. `401`/`403` as for a phrase.

---

## Response

Success responses use the shared controller envelope from
`src/shared/infrastructure/utils/controllerHelpers.ts` — the Quick Capture payload is under `data`:

```json
{
  "success": true,
  "data": { "...QuickCaptureResult..." },
  "message": "Quick capture processed",
  "timestamp": "2026-09-02T16:24:23.000Z"
}
```

HTTP status on success is always `200` (including `no_transaction` — nothing was parsed, or every record the text
names was refused for what it says; the request itself succeeded). A record that **could not be written** — the
database is busy, the disk — is never a `200`: see [A record that could not be written](#a-record-that-could-not-be-written-299).

### `data` — `QuickCaptureResult`

| Field | Type | Notes |
|---|---|---|
| `status` | `"saved" \| "needs_review" \| "no_transaction"` | See table below. |
| `text` | `string` | The trimmed input text, echoed back. |
| `source` | `RecordSource` \| absent | Echoed from the request; the key is omitted from JSON when no source was sent. `apple_pay` for a [payment](#payments-post-apiquick-capturepayment); on a repeat of a payment, the source of the record found by its `clientId`. |
| `transactions` | `CapturedTransaction[]` | Transactions the pipeline **already persisted**. May be empty. |
| `debts` | `[]` | Always empty since #266: a debt the AI names is written as an expense in «Другое» (decision Д2). Kept only so a cached old Mini App bundle that reads `debts.length` does not break; clients must not read it. |
| `ack` | `CaptureAck` | Ready-to-render confirmation (Russian), shared by all clients. |
| `review` | `CaptureReview` | Machine-readable reasons the capture may need attention. |
| `withoutAmount` | `CapturedWithoutAmount[]` \| absent | FT-123. What the text names without an amount («такси» in «кофе 25к, такси»): **nothing is written** for these. Each item: `description`, `category` (the parser's choice, by name), `type`, `semanticType?`, `date?`, `paymentKind?` (`cash` \| `card`), `merchant?`. The key is omitted when there are none; a repeat of the `clientId` carries the first answer's list (#440). The bot asks «Сколько?» and writes the item with the answer (`QuickCaptureService.captureWithAmount`); the Mini App (#304) says it under the phrase on the review screen, «Без суммы, не записал: такси — напишите с суммой» («с суммой» with a non-breaking space, #558), and when the text wrote nothing else it says the same in a toast instead of «Не понял, что записать» and keeps the text in the field to add the amount; the iOS app shows the same line with «скажите». |
| `notWritten` | `CapturedNotWritten[]` \| absent | #299. Records the text names that were **not written**: as a rule refused for what they say, so sending the text again would not write them either. Each item: `description` (as the text names it: «машина») and `reason` — `amount_too_large` (over 1 000 000 000), `amount_invalid` (not a number above zero), `no_account` (no visible account in the record's currency; the item then has `currency`), `refused` (any other refusal of the record itself). A write that failed is no reason here: a text is written by one statement, whole or not at all (#608, [A record that could not be written](#a-record-that-could-not-be-written-299)); the reason `not_saved` it once had is gone from the clients too (#618). The other records of the text are written; `ack.summary` names the refused ones too. The key is omitted when there are none. A repeat of the `clientId` carries the same list as the first answer: it is kept with `withoutAmount` ([Leftovers of a text](#leftovers-of-a-text-440)). The bot says each with its reason. The Mini App (#558) says each under the phrase on the review screen, «Не записал: машина — сумма больше 1 000 000 000» (a reason it does not know: «запись не прошла проверку»), and when the text wrote nothing it says the names and the reason in a toast instead of «Не понял, что записать» and keeps the text in the field (reasons that differ — the first one's and «ещё N», the second line of a toast being one cut line). On the review screen and the iOS card the refused come before the named without an amount. The iOS app says the same lines with «скажите» on the card «Последняя фраза» and under «Записал…» in its notification; a phrase only of refusals is «Не записал: …», not «Не нашёл операцию», and a phrase written in part gets the warning haptic. After a repeat that carries neither `withoutAmount` nor `notWritten` nor an account name both clients add «Первый ответ потерялся — не знаю, всё ли из фразы записано»: since #440 such a repeat is a text written whole, or one sent before #440, or one whose leftovers could not be kept. |
| `transfers` | `CapturedTransfer[]` \| absent | #763. Money the text moved between two of the user's own accounts of one currency («перевёл 200к с карты на наличные», «снял 500к» to a cash account): a move of kind `transfer`, not a record — both balances change, the total does not, and it is never an expense. Each item: `id` (the move's: `DELETE /api/moves/:id` cancels it), `fromAccount` and `toAccount` by name, `amountMinor`, `currency`, `date`, and `repeated: true` when an earlier send of the same `clientId` made it (`account_moves.client_id`, unique per user; a cancelled one is not made again). `ack` is «Перевёл» with «Карта → Наличные · 200 000 сум». Only a text of one item makes one. When the accounts do not allow it (a date before an account's opening) the item is in `notWritten` with `reason: "own_transfer"`, `fromAccount` and `toAccount` instead. The key is omitted when there are none. The bot sends «Перевёл: …» with «Отменить»/«Вернуть»; the Mini App says «Перевод записан» in a toast with «Отменить»; the iOS app shows the ack's line. |

### `status`

| Status | When |
|---|---|
| `saved` | At least one transaction was created and none is flagged `needsReview`; or the text made only a transfer between the user's own accounts (`transfers`, #763). |
| `needs_review` | At least one created transaction has `needsReview: true`. |
| `no_transaction` | Nothing was written and nothing failed: nothing was parsed, or every record the text names was refused for what it says — then `notWritten` and `ack` («Не записал») say what and why (#299). Final: sending the same text again changes nothing. |

A record is flagged `needsReview` by the parse (returned-money wording, an amount it misread), by the account
(dollars kept on a сум account) and, since #305, by the **large-amount rule** (`isSuspiciouslyLarge`,
`src/modules/voiceProcessing/domain/largeAmount.ts`): an expense in сум from 10 000 000 in a category of small everyday
spending — the starter categories «Кафе», «Транспорт», «Продукты», «Связь», «Здоровье», renamed or not. «кофе 25000000»
is most likely «кофе 25000», so the record is written as sent, flagged, and the answer is `needs_review`; the rule is
the same for a phrase and a voice from any source. An Apple Pay payment (`/payment`) is not checked by it: its amount
comes from the bank. The bot asks «сумма верная?» on top of the flag and takes it off with the answer — only when the rule alone put
it: the writer marks such a record `originalParsing.largeAmount: true` (#448); a flag of the parse or of the account stays.

**There is no `draft` status.** There is no parse-without-save path, so a status the code cannot produce is deliberately
absent from the type union (`src/modules/quickCapture/domain/quickCaptureTypes.ts`). There is also no `error` status —
failures are transport-level HTTP errors (see [Errors](#errors)), never a `200` body with `status: "error"`.

### A record that could not be written (#299)

A write that fails — the database is busy or read-only, the disk, a category or account lookup that threw — answers
`500 INTERNAL_ERROR` with the message `The capture was not saved, send it again` and nothing else; the cause is in
the server log. Before #299 the record was dropped with a line in the log and the answer was `200 no_transaction`,
which a client takes as final: the iOS queue stopped sending the phrase, and the record was lost.

- **A text is written whole or not at all (#608).** Its records are checked and resolved first, then written by one
  SQLite statement (`TransactionRepository.createMany`, one `INSERT … VALUES (…), (…)`): a failure of any of them — a
  row the database refuses, a lock not waited out, the process stopped during the write — leaves none, and the answer
  is the `500`. Nothing is ever taken back. So a repeat of the `clientId` does not find a part of the text and answer
  `repeated` with it: it reads the text again and writes all of its records, each once (`<clientId>`, `<clientId>:1`,
  …). The free limit counts the records once they are in.
- **Clients send it again.** The iOS queue keeps the capture and tries later on any 5xx (`CaptureClient.outcome`,
  `ios/KapelkaTests/CaptureSendingRulesTests.swift`); after five of Kapelka's own `500 INTERNAL_ERROR` for one capture
  it is «Не уходит» and is no longer sent by itself, with «Отправить ещё раз» and «Убрать» under it (#610,
  `ios/README.md`); the Mini App keeps the text in the field with «Не удалось записать» and sends the same `clientId`
  on the next press (`useSendCapture.test.tsx`); the bot answers a text «Не получилось записать — ничего не сохранил.
  Нажмите «Отправить ещё раз».» with that button (#609; for a voice: «…Скажите ещё раз или напишите текстом.»), and
  the answer to «Сколько?» says «Отправьте это сообщение ещё раз» and leaves its question open.
- **A user lookup that failed is answered the same way (#315).** The user is looked up before the text is read; when
  the lookup fails, the answer is `500 INTERNAL_ERROR` (`The user could not be looked up, send it again`), nothing is
  written, and the clients above do the same: the queue and the Mini App send it again, the bot asks to.
- **A record refused for what it says is not this.** An amount over 1 000 000 000 would be refused again on every
  retry, so it is `200` with the record in `notWritten` (above), and the rest of the text is written.
- **A busy database is waited for.** The app's connection waits up to 3 s for a database another process holds
  (`PRAGMA busy_timeout`, `DATABASE_BUSY_TIMEOUT_MS`) before the write fails.
- **`not_saved` is gone (#608, #618).** Before, the records written before a failure were taken back one by one,
  and when that failed too the answer was `200` with them and the rest of the text as `not_saved`. With one write
  there is no text saved in part, and the reason is removed from the server, the bot, the Mini App and the iOS app:
  they all get their answers from this server. A reply kept in the iOS queue file from before is read as any reason
  the app does not know — «запись не прошла проверку».

#### Not covered

- **The process stopped after the write and before the answer** (killed, power): the text is in, whole, and no answer
  is sent. The repeat of the `clientId` answers `repeated` with all of it; the free limit may not have counted it.
- **The leftovers of a text could not be kept** (#440, below): its records are in and the first answer goes as it is,
  with a `warn` «Quick capture leftovers not kept» (counts only); a repeat then shows its records without
  `notWritten` and `withoutAmount`, and the clients say under them that the first answer was lost (#558).

### Leftovers of a text (#440)

What a text named and did not write — `notWritten` and `withoutAmount` — is kept by its `clientId` in
`capture_leftovers` (`user_id`, `client_id`, the two lists as JSON; migration `CaptureLeftovers1763100000000`), so a
repeat after a lost answer names them as the first answer did, `ack.summary` included. Only a text with a `clientId`
that left something out has a row; a text written whole has none. A text of which nothing was written — every record
refused, or named without an amount — is answered from the row too, `repeated: true`, without reading the text again
(no AI call), as a text with records is. The row is written after the records, by its own statement: a failure to
write it fails nothing (above). A row that cannot be read is no row. A text leaves a row only when something of it was not
written; rows older than 90 days are removed at the start of the server (#686), as the sync tombstones.

Everything in `transactions` is **already written to the database** by the time the response is sent. A
`needs_review` result is a request to correct a saved row, not a pending draft awaiting confirmation.

### `CapturedTransaction`

| Field | Type | Notes |
|---|---|---|
| `id` | `string` | Persisted transaction id. |
| `amount` | `number` | Always positive; direction is in `type`. In the record's `currency`, major units. |
| `amountMinor` | `number` | FT-114. The same amount in integer minor units (tiyin, cents), as the review screen computes it. |
| `currency` | `"UZS" \| "USD"` | FT-103. `USD` when the text says «$», «долл…», «usd»; otherwise `UZS`. |
| `accountId` | `string` | FT-103. The account the record went to (named in the text, «нал» → cash, «картой» → card, else the default). |
| `accountName` | `string?` | FT-103. That account's name, for the ack. |
| `assumptions` | `CaptureAssumption[]` | FT-103. What the parse took for granted: `thousands` («45» read as 45 000), `category` (FT-138: a category no word of the record names — the AI's own choice, or «Другое» for a word the fast path did not recognise («стрижка 50000»); none when the words name it by the user's category name, a category-dictionary word or a learned pattern, and none for a fast-path transfer, savings or cash withdrawal; a single-record `ack` then shows «Покупки?»), `account` (`reason: hint \| default`), `currency` (`reason: no_usd_account` — dollars kept on a сум account, record flagged `needsReview`). Shape: [docs/pastel/api.md](pastel/api.md#записи-валюта-и-источник-ft-103). |
| `type` | `"income" \| "expense"` | |
| `semanticType` | `TransactionSemanticType` | e.g. `expense`, `income`, `own_transfer`, `saving_deposit`, `cash_withdrawal`. Normalized from `type` when the parser did not set one. |
| `category` | `string` | The user's category **name** (`"Транспорт"`, `"Кафе"`) since FT-099. |
| `categoryId` | `string` | FT-114. The user's category id, the same as the stored record's `categoryId`: the review screen shows and changes the category by it. |
| `description` | `string?` | |
| `merchant` | `string?` | |
| `date` | `string` | As produced by the parser: `YYYY-MM-DD` or a full ISO timestamp. |
| `confidence` | `number?` | 0–1, when the parser provided one. |
| `needsReview` | `boolean` | Always a real boolean (missing → `false`). |
| `countsAsRealExpense` | `boolean` | Mirrors `countsAsRealExpense(semanticType)` so clients never re-derive transfer/savings semantics. `false` for income, own transfers, savings deposits and cash withdrawals. |

### `ack`

Pure formatter (`src/modules/quickCapture/application/buildCaptureAck.ts`) of the HTTP response. What the clients
show of it:
- **The iOS app** builds its lines from `records` (`WrittenText`: the notice, the card «Последняя фраза»). It takes
  `ack.summary` only when the answer carries no records — a server before FT-255: in the payment notice (the
  payment's own line if the summary is empty), the phrase notice and the card (`NoticeText.swift`, `LastPhrase.swift`).
- **The Mini App** maps `ack` into its capture result (`toCaptureFeedback.ts`), but no screen prints `title`, `summary`
  or `details`: it reads only whether something was written and whether it needs a check (haptics, which lists to
  read again); the review screen shows the records themselves.
- **The Telegram bot** does not use it — it answers with its record message ([Telegram uses the same
  boundary](#telegram-uses-the-same-boundary)). Russian, currency rendered as `сум` with space-grouped thousands.

| Field | Type | Notes |
|---|---|---|
| `title` | `string` | `Записал` · `Нужно проверить` · `Записал N` · `Записал N · M к проверке` · `Не нашёл операцию` |
| `summary` | `string` | Single capture: `Label · Amount сум · Category` (category dropped when it duplicates the label). Multi-capture: one `Label · Amount сум` line per transaction, newline-joined. |
| `details` | `string?` | Single capture only: `Сегодня` or the calendar day, plus `· Не входит в расходы` when the transaction is not a real expense (transfers/savings/withdrawals; not shown for plain income). |
| `actions` | `("edit" \| "delete" \| "review")[]` | `["edit","delete"]` normally, `["edit","delete","review"]` when something needs review, `[]` when nothing was found. |

`actions` are hints for the client UI; this endpoint does not implement them — edit/delete go through the existing
transaction routes.

### `review`

```json
{ "reasons": ["transaction_needs_review"] }
```

`reasons: []` when there is nothing to check. `transaction_needs_review` — at least one created transaction is flagged.
The reason `debt_detected` is gone with debts (#266).

---

## Errors

Validation and server errors use the nested envelope from `handleControllerError`:

```json
{
  "success": false,
  "error": { "code": "VALIDATION_ERROR", "message": "Text is required and cannot be empty", "timestamp": "..." }
}
```

Auth and rate-limit middleware answer earlier in the chain and use a **flat** shape
(`{ "success": false, "error": "<message>", "code": "<CODE>" }`). Clients must handle both.

| Status | `code` | Cause |
|---|---|---|
| 400 | `VALIDATION_ERROR` | `Text is required and cannot be empty` — `text` missing, not a string, or whitespace-only |
| 400 | `VALIDATION_ERROR` | `Text is too long (maximum 2000 characters)` |
| 400 | `VALIDATION_ERROR` | `Source must be one of: telegram, miniapp, ios_shortcut` |
| 400 | `VALIDATION_ERROR` | `capturedAt must be an ISO 8601 time with seconds and a time zone, …` — field `capturedAt` |
| 400 | `VALIDATION_ERROR` | `capturedAt is older than 30 days` (not for a repeat of a `clientId`); a time ahead of the server is not an error |
| 400 | `INVALID_JSON` | Malformed JSON body (global error handler) |
| 413 | `PAYLOAD_TOO_LARGE` | A body over 100 KB (#272, `JSON_BODY_LIMIT_BYTES`); the longest phrase is at most 12 KB of JSON. The body is read only as JSON and after closed access |
| 400 | `INVALID_USER_ID` | A body or query `userId` that is not one non-blank string — a number, an array, `null`, `''` (FT-162) |
| 401 | `MISSING_AUTH_HEADER` | No `Authorization` header, no browser session |
| 401 | `INVALID_DEV_USER_ID` | Outside production, from this machine: an `X-Dev-User-Id` that is not a Telegram id (`123abc`, #255); with `ALLOWED_TELEGRAM_IDS` set it is `403 ACCESS_NOT_ALLOWED` first |
| 403 | `ACCESS_DENIED` | The body `userId` is not the signed-in user |
| 403 | `ACCESS_DENIED` | A Shortcut's `X-Shortcut-User-Id` is not `SHORTCUT_CAPTURE_OWNER` (or not a Telegram id) |
| 403 | `ACCESS_NOT_ALLOWED` | The signed-in user, or the Shortcut owner, is not in `ALLOWED_TELEGRAM_IDS` (FT-153) |
| 401 | `INVALID_SHORTCUT_TOKEN` | A Shortcut request whose `X-Shortcut-Capture-Token` is missing, empty or wrong while a token is configured (always in production) |
| 403 | `SHORTCUT_CAPTURE_DISABLED` | A Shortcut request in production without the Shortcut set up (`SHORTCUT_CAPTURE_TOKEN` of 32+ characters and `SHORTCUT_CAPTURE_OWNER` on the list) |
| 403 | `SHORTCUT_CAPTURE_TOKEN_REQUIRED` | Outside production: a Shortcut request through the tunnel or from the network while `SHORTCUT_CAPTURE_TOKEN` is empty |
| 403 | `SHORTCUT_OWNER_REQUIRED` | Outside production: a Shortcut request with neither `SHORTCUT_CAPTURE_OWNER` nor `X-Shortcut-User-Id` |
| 401 | `INVALID_AUTH_FORMAT` | `Authorization` header not in `tma <initData>` form |
| 401 | `INVALID_AUTH` | initData hash mismatch: not signed by this bot's token, or unreadable |
| 401 | `INIT_DATA_EXPIRED` | initData signed by this bot but older than 24 hours (#316): Telegram renews it only when the Mini App is opened again |
| 401 | `MISSING_USER_DATA` | Valid initData without a `user` payload |
| 429 | `AI_RATE_LIMIT_EXCEEDED` | Shared AI rate limit exhausted for the IP |
| 429 | `AI_DAILY_LIMIT` | The person's AI readings for today are spent (#770); `Retry-After` until midnight in Tashkent |
| 500 | `AUTH_NOT_CONFIGURED` | `TG_BOT_API_KEY` missing while validating initData |
| 500 | `INTERNAL_ERROR` | `The capture was not saved, send it again` — a record could not be written (#299); nothing of the text is left written, the same `clientId` sent again writes it. See [A record that could not be written](#a-record-that-could-not-be-written-299) |
| 500 | `INTERNAL_ERROR` | `The user could not be looked up, send it again` — the lookup of the capture's user failed (#315); nothing is parsed or written, the same `clientId` sent again writes it. See [User id resolution](#user-id-resolution) |
| 502 | `EXTERNAL_SERVICE_ERROR` | `External service is unavailable, try again later` — OpenAI did not read a phrase that needs it (#302, #446). A simple «<label> <amount>» never gets it: a label that names one of the user's categories («такси 18000») is written without the AI, and one that names none goes to the AI but, if the AI fails, is written to «Другое» as a guess («Другое ?», FT-143). Only a phrase the simple path does not read (several records, an item without an amount, more words than a label and an amount) fails with it. The causes: a timeout after `OPENAI_TIMEOUT_MS` and its retries, a quota, a refused key, an empty or unreadable answer. Nothing is written; send the same request later with the same `clientId`. The answer has the code, this one message and `timestamp` — no `context`; which call failed and the SDK's text are in the server log. A payment does not get it for its category: one the AI could not choose goes to «Другое» |
| 500 | `INTERNAL_ERROR` | Any other unexpected failure. The underlying error message is **not** leaked to the client. |

Validation failures never reach the service, so they cost no OpenAI call and write nothing.

---

## Examples

### Capture from this machine (local dev)

```bash
curl -sS -X POST http://localhost:3000/api/quick-capture \
  -H 'Content-Type: application/json' \
  -H 'X-Dev-User-Id: <TELEGRAM_ID>' \
  -d '{"text":"такси 18к","source":"miniapp"}'
```

```json
{
  "success": true,
  "data": {
    "status": "saved",
    "text": "такси 18к",
    "source": "miniapp",
    "transactions": [
      {
        "id": "tx-1",
        "amount": 18000,
        "amountMinor": 1800000,
        "currency": "UZS",
        "accountId": "acc-1",
        "accountName": "Карта",
        "assumptions": [
          { "kind": "account", "name": "Карта", "reason": "default" }
        ],
        "type": "expense",
        "semanticType": "expense",
        "category": "Транспорт",
        "categoryId": "cat-transport",
        "description": "такси",
        "merchant": "такси",
        "date": "2026-09-02",
        "confidence": 1,
        "needsReview": false,
        "countsAsRealExpense": true
      }
    ],
    "debts": [],
    "ack": {
      "title": "Записал",
      "summary": "Такси · 18 000 сум · Транспорт",
      "details": "Сегодня",
      "actions": ["edit", "delete"]
    },
    "review": { "reasons": [] }
  },
  "message": "Quick capture processed",
  "timestamp": "2026-09-02T16:24:23.000Z"
}
```

### Authenticated Mini App capture

```bash
curl -sS -X POST https://<tunnel-host>/api/quick-capture \
  -H 'Content-Type: application/json' \
  -H "Authorization: tma $TELEGRAM_INIT_DATA" \
  -d '{"text":"кофе 35000","userId":"<TELEGRAM_ID>","source":"miniapp"}'
```

### Needs review

```json
{
  "status": "needs_review",
  "text": "перевел 500к",
  "transactions": [{ "id": "tx-review", "needsReview": true, "...": "..." }],
  "debts": [],
  "ack": { "title": "Нужно проверить", "summary": "Перевел · 500 000 сум", "details": "Сегодня", "actions": ["edit", "delete", "review"] },
  "review": { "reasons": ["transaction_needs_review"] }
}
```

### A record refused for what it says (#299)

«кофе 25к и машина 1.2 млрд»: the coffee is written, the car is over the limit of one record.

```json
{
  "status": "saved",
  "text": "кофе 25к и машина 1.2 млрд",
  "transactions": [{ "id": "…", "amount": 25000, "category": "Кафе", "description": "кофе", "…": "…" }],
  "debts": [],
  "ack": {
    "title": "Записал",
    "summary": "Кофе · 25 000 сум · Кафе\nМашина — не записал: сумма больше 1 000 000 000",
    "details": "Сегодня",
    "actions": ["edit", "delete"]
  },
  "review": { "reasons": [] },
  "notWritten": [{ "description": "машина", "reason": "amount_too_large" }]
}
```

With nothing else in the text the status is `no_transaction` and the ack is
`{ "title": "Не записал", "summary": "Машина — сумма больше 1 000 000 000", "actions": [] }`.

### Nothing recognized

```json
{
  "status": "no_transaction",
  "text": "привет",
  "transactions": [],
  "debts": [],
  "ack": { "title": "Не нашёл операцию", "summary": "Не удалось распознать сумму или операцию", "actions": [] },
  "review": { "reasons": [] }
}
```

---

## Telegram uses the same boundary

- **Text messages** (`createTextMessageHandler`, `src/delivery/messaging/telegram/handlers/messageHandlers.ts`) call
  `quickCaptureModule.getQuickCaptureService().capture({ text, userId, source: 'telegram', clientId,
  inputDay })` — the exact same service the HTTP route calls. Telegram is a client of the boundary, not a parallel
  implementation. `clientId` is the message's (FT-167); `inputDay` is the day it was sent (FT-182, below).
- **Voice messages** still go through `ProcessVoiceInputUseCase` (download → transcription → parse); `capture()` takes
  text only. Both write through the same `ParsedRecordWriter` (#301). Voice does **not** produce a
  `QuickCaptureResult`; its records are mapped with `toCapturedTransaction()` only to tell which category is a guess
  and which amount was read as thousands. Its records get `source: 'telegram'` from `VoiceInput.source`, and its day of
  input comes as `VoiceInput.today`.
- **The time of input is when the message was sent** (FT-182, `utils/messageTime.ts`). While the PC is off, Telegram
  keeps a message up to 24 hours, and the bot reads it once the PC is on. Dated by the time it was read, a phrase sent
  on Thursday evening would land on Friday and its «вчера» on Thursday. So the bot dates every record of a message by
  the day of Telegram's `message.date` (Unix seconds) on the user's calendar (`messageDay`):
  - text sends that day as `inputDay`, which the service takes as is (the HTTP route never sets it);
  - voice sends it as `VoiceInput.today`;
  - the amount after a quick-add category is written on it.

  **The bot always trusts that time** (decision 2026-10-30); the limits of [Time of input](#time-of-input-capturedat)
  are a phone's, not the bot's. A phone's clock can be wrong; Telegram's is right, and it keeps a message only 24
  hours. So a message time more than 30 days old or more than 24 hours ahead means the server's clock is off, and its
  day would be the wrong one. Such a time is logged with a `warn` (`problem`, `aheadMinutes`), as is one more than
  5 minutes ahead, the WSL lag after a sleep; the records still get the message's day. A message without a date (there
  is none in practice) is written on the server's today.
- **What else needs no time of input.** The bot does not read an edited message (`edited_message`): only `message`
  updates reach the handlers, so an edit writes nothing. The buttons («Изменить», «Отменить», «Вернуть») and `/undo`
  change records already written, which keep their day. The answer to «Сколько?» writes the item on the phrase's day:
  an item the AI gives neither an amount nor a date gets the day the phrase was said when it is parsed.
- **The bot does not show the `ack`.** It answers a phrase, text or voice, with **one record message** for all its
  records (FT-122, `sendRecordMessage` in `utils/recordMessageView.ts`, wording in `formatters/recordMessage.ts`,
  `docs/pastel/components/BotRecord.md`): the records are read back from the database, «Расход −18 000 сум», «Транспорт ·
  «Такси»», the account and the date, a voice with «Расслышал: «…»», and the keyboard «Изменить» / «Отменить» (several
  records — a line and a button each, «Отменить все»). A guessed category carries «?» (FT-138); an item without an
  amount is asked «Сколько?» (FT-123); refused records follow as a line each (`notWrittenText`, #299). The message and
  its records are kept in `bot_messages`, so the buttons and `/undo` work after a restart.
- **No confidence gate.** The bot does not read `confidence`; what needs a look is `needsReview` and the «?» of a
  guessed category, as in the contract. The only question that holds records back is the large amount
  (`isSuspiciouslyLarge`, «Пока не записал — сумма верная?»).
- **A failed write** (`StorageError`, [below](#a-record-that-could-not-be-written-299)) is answered to a text as a reply
  to it with «Отправить ещё раз» (#609, `CAPTURE_RETRY_CALLBACK`): the button sends the same phrase with its message's
  `clientId`, so a write that did land is found and confirmed, not written twice; a double press confirms once (#618).
  A voice gets «…Скажите ещё раз или напишите текстом.» without a button.

---

## Current limitations

1. **`source` is stored, the Shortcut contract is unchanged.** Since FT-103 every record keeps its `source`; the
   request and the old response fields did not change, the new response fields are additive.
2. **No parse-without-save / draft.** Every successful capture writes immediately. There is no
   `/parse` + `/commit` split and no `draft` status. The Mini App's review screen (FT-114) therefore edits and
   deletes already-saved rows: each change is a `PUT /api/transactions/:id`, «×» a soft delete with restore, and
   «Изменить» / «Назад» delete the capture's rows and return the text to the field.
3. **Idempotency only with `clientId`.** Since FT-106 a request with a `clientId` is safe to retry; without one a
   retried request still creates duplicate transactions.
4. **Rate limit is coarse.** The AI limiter is per-IP (20/15min, shared with `/api/voice/*` until #221); it is not
   per-user and cannot be tuned separately for capture.
5. **The time of input, not a date.** `capturedAt` (FT-175) dates a capture by when it was typed, at most 30 days back
   and at most 24 hours ahead of the server's clock; a client cannot set a record's date directly. A day in the phrase («5 октября») still goes
   through the parser.
6. **The Mini App Home composer calls this endpoint** (FT-114, replacing the quick-capture card). Authenticated
   Telegram Mini App users send a phrase through `POST /api/quick-capture` with a `clientId` per phrase; its records
   — one or several — open one review screen. There is no guest mode (decision Д4 in the Mini App, #206 in the
   backend): every capture is for a signed-in user or the Shortcut's owner.
7. **One Shortcut token per server.** See [iOS Shortcut capture](#ios-shortcut-capture) — a shared token bound to one
   owner (FT-155); revoked by a new value and a restart; no per-device tokens, expiry or audit trail.
8. **Blank-text guard exists in two places.** The route rejects blank text with `400`; the service additionally
   short-circuits blank input to `no_transaction` without calling the parser. The service-level path is only reachable
   by in-process callers such as the Telegram handler.
9. **A payment is not matched to a phrase.** The same purchase paid by Apple Pay and also typed or said is two records
   (FT-161, «Дубль Apple Pay»); `source: apple_pay` marks the paid one. A payment is always an expense: a refund from
   Wallet, if it ever comes, is not told apart; the app refuses a signed amount as a format it does not know, so a
   «-5,00 UZS» stays on the phone (FT-179).

## Planned but not implemented

Referenced in the earlier plans/spec, absent from the shipped contract:

| Item | Where it was proposed | Status |
|---|---|---|
| `occurredAt` request field | `docs/archive/hermes/plans/2026-09-02_130400-api-first-quick-actions-spec.md` §5.2 | Not implemented; ignored if sent. The time of input `capturedAt` shipped instead (FT-175, see [above](#time-of-input-capturedat)). |
| `clientRequestId` idempotency key | same, §5.2 | Not implemented; ignored if sent. |
| `draft` status + `POST /api/quick-actions/parse` / `/commit` | same, §5.3 | Not implemented. |
| `error` status in the response body | same, §5.2 | Not implemented — errors are HTTP status codes. |
| Singular `transaction` field | same, §5.2 | Shipped as the array `transactions` (multi-item input is supported). |
| `change_category` ack action | same, §5.2 | Not implemented; actions are `edit` / `delete` / `review`. |
| Per-user Shortcut token auth | implementation plan, Phase I | Not implemented. One server token bound to one owner shipped instead (`FT-075`, `FT-155`, see [Auth](#ios-shortcut-capture)); per-device issuance and expiry are not planned while there is one user. |

---

## Source of truth

Read these before changing the contract:

- `src/modules/quickCapture/domain/quickCaptureTypes.ts` — the contract types
- `src/modules/quickCapture/application/quickCaptureService.ts` — status resolution
- `src/modules/quickCapture/application/buildCaptureAck.ts` — ack wording
- `src/modules/quickCapture/application/toCapturedTransaction.ts` — shared transaction mapping (also used by voice)
- `src/modules/quickCapture/domain/capturedAt.ts` — the format, limits and day of `capturedAt` (FT-175)
- `src/modules/voiceProcessing/domain/phraseDay.ts` — «сегодня», «вчера», «позавчера» on the fast paths (FT-175)
- `src/modules/quickCapture/domain/paymentCapture.ts` — the amount format and name limits of a payment (FT-176)
- `src/modules/quickCapture/presentation/controllers/paymentRequest.ts` — the payment body, field by field (FT-176)
- `src/modules/voiceProcessing/application/recordPayment.ts` — how a payment is written: category, account, assumptions
- `src/modules/voiceProcessing/domain/categoryGuess.ts` — `categoryNamedBy`, the category a label or merchant names
- `src/modules/quickCapture/presentation/controllers/quickCaptureController.ts` — HTTP validation, auth, rate limit,
  both capture routes and the ping (#464)
- `src/delivery/web/express/middleware/authMiddleware.ts` — `allowShortcutCapture` (the Shortcut token and its owner);
  `requireShortcutToken` on the ping (#464), over `shortcutOwnerOrRefuse`; the records routes' `requireAuthOrAppToken`
  (FT-218) went in #464
- `src/shared/domain/access/shortcutCaptureAccess.ts` — the Shortcut setting rules, also checked at start
- `src/delivery/web/express/middleware/appSignatureMiddleware.ts` and `src/modules/user/domain/appSignature.ts` — the
  app's signature date: when it is kept, its format and limits (#450)
- `src/delivery/web/express/expressServer.ts` + `src/index.ts` — mount path
- `src/delivery/messaging/telegram/handlers/messageHandlers.ts` — Telegram as a client

Tests that pin this behavior:

- `tests/quickCaptureRoutes.test.ts` — HTTP validation, auth, envelope, error mapping
- `tests/shortcutCaptureOwner.test.ts` — the Shortcut in production: owner binding, token, repeats, start checks (FT-155)
- `tests/appTokenRoutes.test.ts` — the token in production (#464): the six records routes ignore it and sign in with
  initData or the session as before, the ping's answers, the log, the limit, and every route of `buildServer` with the
  token only — exactly the two capture routes and the ping differ; outside production — the ping cases in
  `tests/localDevAuth.test.ts`
- `tests/localDevAuth.test.ts`, `tests/allowedTelegramIds.test.ts` — the Shortcut outside production and the list
- `tests/appSignature.test.ts` — the signature date: its format, only with the token, a wrong one ignored, the table (#450);
  `tests/appSignatureReminder.test.ts` — the bot's reminder: the day before, once per date, restarts, retries, a missed day
- `tests/quickCaptureService.test.ts` — status resolution, semantic safeguards, multi-item
- `tests/captureTimeOfInput.test.ts`, `tests/capturedAt.test.ts`, `tests/captureDay.test.ts` — the time of input, its
  limits and repeats, the day words of the fast paths, the Tashkent day before 05:00 (FT-175)
- `tests/paymentAmount.test.ts`, `tests/recordPayment.test.ts`, `tests/paymentCaptureRoutes.test.ts` — payments: the
  amount as it came, the category by the merchant, the account, repeats, the route's errors and auth (FT-176)
- `tests/buildCaptureAck.test.ts` — ack wording
- `tests/captureLeftovers.test.ts`, `tests/captureLeftoversMigration.test.ts` — the leftovers of a text on a repeat,
  per user, a failure to keep them, the migration on a database with data (#440)
- `tests/telegramMessageHandlers.test.ts` — Telegram routing through the boundary
