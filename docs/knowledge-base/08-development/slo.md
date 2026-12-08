# SLO Kapelka (#831)

Измеримые обещания живого экземпляра. Считаются по журналу в Better Stack (источник `kapelka-logs`): у каждого ответа
API строка `Request` с `route` (шаблон маршрута), `method`, `status`, `durationMs` — [`logging.md`](logging.md). Только
числа и шаблоны, никаких сумм и текстов.

| Что | Цель | Окно | Как считается |
| --- | --- | --- | --- |
| Доступность API | ≥ 99,5 % | 30 дней | монитор Better Stack на публичный `/api/health` (каждые 3 мин, из ЕС) |
| Ошибки сервера | < 0,5 % ответов 5xx | 30 дней | `Request`: доля `status >= 500` |
| Скорость API без ИИ | p95 < 400 мс | 7 дней | `Request` без маршрутов разбора (`/api/quick-capture/*`, `/api/ask`, `/api/statements/*`) |
| Разбор фразы | p95 < 4 с | 7 дней | `Request` маршрутов `/api/quick-capture/*` |
| Фразы без «Не записал» | ≥ 90 % | 7 дней | счётчик `capture.leftovers` утренней сводки (#703) против записей |

Бюджет ошибок: 0,5 % от 30 дней ≈ 3,6 ч простоя в месяц. Деплой с перезапуском (несколько секунд) в него укладывается.

## Тревоги

- Монитор `/api/health` (ключевое слово `"status":"healthy"`) и `/webapp/` — письмо Шукуру, если не отвечает 2 минуты подряд.
- Пульс сервера (heartbeat, 5 мин) — `ops/server/kapelka-ops.sh pulse`.
- 5xx > 2 % за 10 минут, p95 разбора > 8 с за 15 минут — тревоги по журналу в Better Stack (настраиваются по данным `Request`).
- Ошибки приложения — Better Stack Errors (`ERROR_TRACKING_DSN`) и тревога админу в Telegram (#702).

## Где смотреть

Better Stack, команда Kapelka: Uptime → мониторы `Kapelka API` и `Kapelka Mini App`; Telemetry → `kapelka-logs`; Errors →
`kapelka`. Claude читает их коннектором Better Stack (`query`, `errors`, `monitors`).
