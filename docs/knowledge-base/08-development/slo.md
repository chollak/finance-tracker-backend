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
- Ответов 5xx — 3 и больше за 10 минут (при малом трафике доля скачет от одного ответа, поэтому счёт, а не процент) —
  тревога «Kapelka: ответы 5xx» на дашборде, письмо.
- p95 разбора фразы (`/api/quick-capture*`) выше 8 с за 15 минут — тревога «Kapelka: разбор фразы p95 > 8 с», письмо.
- Ошибки приложения — Better Stack Errors (`ERROR_TRACKING_DSN`) и тревога админу в Telegram (#702).

## Где смотреть

Дашборд Better Stack «Kapelka здоровье» (Telemetry → Dashboards): ответы по классам, доля 5xx с линией SLO, p50/p95
API, таблица маршрутов (запросы, p95, максимум), p95 разбора фразы. Графики читают метрики, извлечённые из строк
`Request` источника `kapelka-logs` (Logs to metrics): метки `api_route`, `api_status_class` и метрика `api_duration_ms`
(avg, max, count, histogram). Новое поле в строке `Request` попадёт на график только после такого правила.

Better Stack, команда Kapelka: Uptime → мониторы `Kapelka API` и `Kapelka Mini App`; Telemetry → `kapelka-logs`; Errors →
`kapelka`. Claude читает их коннектором Better Stack (`query`, `errors`, `monitors`).
