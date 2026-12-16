# Живой экземпляр в облаке (Hostinger VPS + Tailscale)

Решения 2026-12-06 ([`decisions.md`](../../tasks/decisions.md)): живой экземпляр переезжает с ПК Шукура на VPS
Hostinger KVM 1 (4 ГБ, 1 vCPU, 50 ГБ NVMe, Ubuntu 24.04, оплачен на 24 месяца, еженедельные бэкапы Hostinger). Сервер — в той же сети Tailscale,
из интернета закрыт. **Мерж в `main` = деплой с автоматическим откатом.** ПК остаётся запасным, его инструкция —
[`live-instance.md`](live-instance.md). Задача — #453, руками — #452, план — Claude Doc «Kapelka: переезд на сервер и
автономная поддержка».

## Как устроено

| Часть | Где | Что делает |
| --- | --- | --- |
| `kapelka.service` | сервер, systemd | тот же юнит, что на ПК (`ops/live/kapelka.service`), пользователь `kapelka`, копия `/home/kapelka/kapelka-live` |
| `tailscale serve` | сервер | `https://kapelka.<tailnet>.ts.net` → `127.0.0.1:3000`, только для устройств tailnet; с `funnel-on` — тот же адрес открыт и из интернета (Tailscale Funnel, #775) |
| ufw | сервер | входящие из интернета закрыты все, открыт `tailscale0` и UDP 41641 |
| `kapelka-backup.timer` | сервер, 04:00 Ташкент | `ops/server/backup-offsite.sh`: `backup-db.sh` в `~/backups/local` (30 копий), restic → Backblaze B2 (14 дн / 8 нед / 12 мес) |
| `kapelka-pulse.timer` | сервер, каждые 5 мин | `kapelka-ops.sh pulse` → healthchecks.io; тишина 15 мин — письмо и Telegram |
| `deploy.yml` | Actions, push в `main` | `kapelka-ops.sh deploy`; сбой → откат и issue `board` + `сервер` |
| `ops.yml` | Actions, вручную | фиксированный список действий (ниже) |
| `health.yml` | Actions, каждый час; вс 06:43 | `kapelka-ops.sh check`; по воскресеньям `restore-test`; проблема → issue |

Облачная сессия Claude в tailnet не попадает (только HTTPS-прокси), поэтому сервером управляют workflow: они входят в
tailnet как эфемерный узел `tag:ci` через **workload identity federation** Tailscale — секрета в GitHub нет, а доверие
выдано только workflow из `main` этого репозитория. Дальше — Tailscale SSH как `kapelka`, без root.

Все команды на сервере — `ops/server/kapelka-ops.sh <действие>`; описание каждого — в шапке скрипта.

## Права и границы

- `kapelka` — без пароля; `sudo` только на `systemctl start|stop|restart|reset-failed|status|is-active|enable|disable`
  для `kapelka.service` и `kapelka-backup.service` и на `/usr/local/sbin/kapelka-bootstrap`.
- `kapelka-bootstrap` обновляет root-копию `/opt/kapelka-ops` до `origin/main` и запускает оттуда `bootstrap.sh` как
  root. Значит, код из `main` может менять систему — так же, как он и так выкатывается. В `main` попадают только PR.
- Tailscale ACL: `tag:ci` достаёт только `tag:kapelka-server:22` и входит только как `kapelka` (политика — в #452).
- **Журналы Actions публичные.** Скрипты печатают только статусы и счётчики. Никогда: журнал приложения, значения из
  `.env.local` и `ops.env`, адрес в tailnet (его маскирует действие подключения), суммы и записи.
- Секреты: ключ авторизации Tailscale — один раз в браузерном терминале Hostinger, скрытым вводом `bootstrap.sh`; ключи B2, пароль restic и адреса healthchecks —
  в секретах GitHub, на сервер они попадают через `ops.yml → configure` по stdin в `~/.config/kapelka/ops.env` (600).
- Без «да» Шукура Claude не делает: удаление сервера, снимков и бэкапов, смена тарифа, бэкфиллы, открытие сервера в
  интернет, ротация токена бота.

## Действия `ops.yml`

Запуск: `gh api -X POST repos/chollak/finance-tracker-backend/actions/workflows/ops.yml/dispatches -f ref=main
-f inputs[action]=status`.

| Действие | Что делает |
| --- | --- |
| `status` / `check` | `key=value`: служба, автозапуск (`boot`, #912), `/api/health`, бот, коммит, ветка, `live-good`, миграции, диск, память, возраст бэкапа, обновления; `check` падает со списком проблем (среди них диск от 85% и меньше 400 МБ свободной памяти) |
| `start` / `stop` / `restart` | `systemctl enable --now` / `disable --now` / `enable` + `restart` и ожидание здоровья. Служба обязана быть в автозапуске: ночью в 04:30 сервер перезагружается после обновлений, и только `enabled` поднимается сама (#912); `deploy` тоже включает автозапуск, выключает — только `stop` |
| `rollback` | на сборку до последнего деплоя (один шаг назад), с откатом миграций этого деплоя |
| `backup-now` / `backup-init` / `restore-test` | бэкап сейчас; `restic init` один раз; восстановление последнего снимка в пустую папку, `integrity_check`, счётчик записей |
| `configure` | секреты GitHub → `ops.env`; секреты самого приложения `ERROR_TRACKING_DSN`, `LOGS_SOURCE_TOKEN`, `LOGS_INGEST_HOST`, `ALLOWED_TELEGRAM_IDS` (кого пускать, #778: id через запятую, свой — обязательно) → `.env.local` с перезапуском службы, если что-то поменялось (#704, #705) |
| `env-set` | одна несекретная настройка `.env.local` из списка (`ENABLE_TELEGRAM_POLLING`, `OPENAI_MODEL`, `WHISPER_MODEL`, `OPENAI_REASONING_EFFORT`, `LOG_LEVEL`, `FREE_LIMITS_ENABLED`, `OPENAI_TIMEOUT_MS`, `OPENAI_MAX_RETRIES`, `ADMIN_ALERTS`, `AI_DAILY_LIMIT`); потом `restart` |
| `web-app-url` | `WEB_APP_URL` и кнопка меню бота по имени сервера в tailnet (адрес не печатается); потом `restart` |
| `disk` | место на диске, размер `data/` и локальных бэкапов |
| `metrics` | счётчики приложения за 8 дней из `metrics_daily` (#703): `день имя значение`, только числа — так Claude видит, что происходит, из облака |
| `bootstrap` | повторить `bootstrap.sh` из свежего `main` |
| `funnel-on` / `funnel-off` | Tailscale Funnel (#775): адрес Mini App открыт из интернета / снова только tailnet. Входящих портов не нужно — трафик приходит через tailscaled, ufw не меняется. Кто может пользоваться — решает `ALLOWED_TELEGRAM_IDS`. Нужен один раз `nodeAttrs` `funnel` для `tag:kapelka-server` в политике Tailscale; `status` печатает `funnel=on|off`. Метка `/etc/kapelka/funnel` сохраняет Funnel при повторном `bootstrap` |

## Деплой и откат

`deploy.yml` на каждый push в `main` (когда переменная репозитория `KAPELKA_AUTODEPLOY=true`) вызывает
`kapelka-ops.sh deploy`:

1. Копия не на `main` (после отката) — `git switch main`. Ставит Node из нового `.nvmrc` (`nvm install`).
2. Запоминает `live-good` и число миграций, делает `.backup` базы в `data/backups/pre-deploy-*.sqlite` (5 последних).
3. `scripts/live-update.sh` — как на ПК: pull, `npm ci`, сборка, перезапуск, ожидание `/api/health` 200, тег
   `live-good`.
4. Сбой — **автоматический откат**: если обновление применило миграции, служба останавливается и они отменяются новым
   кодом (`migration:revert` столько раз, сколько их добавилось — записи сохраняются); затем `git switch --detach
   live-good`, сборка, перезапуск, проверка здоровья. Код выхода 2 — откатились и работаем, 3 — откат не удался.
5. Workflow открывает issue «Деплой … откатан» (или «не откатился») с метками `board` и `сервер`.

Миграции, как и раньше, сначала проходят на копии настоящей базы до мержа — автооткат страховка, а не проверка.

### Откат вручную

Код 3 значит: служба, скорее всего, остановлена, база — как оставила отменённая миграция. Порядок: `ops.yml → status`;
если `migration:revert` не прошёл — база не тронута откатом, и есть копия `data/backups/pre-deploy-*.sqlite` прямо
перед деплоем. Вернуть её — изменение настоящих данных: только с «да» Шукура, через Remote Control на сервере или
новое действие в `kapelka-ops.sh` отдельным PR. Подробности путей отката — [`live-instance.md`](live-instance.md),
«Откат».

## Бэкап и восстановление

`backup-offsite.sh` ночью: `scripts/backup-db.sh` (онлайн-копия, `PRAGMA integrity_check`, JSON рядом, обучение
пользователей `data/learning/` архивом `.learning.tar.gz`) в `~/backups/local` (30 копий) — каждую ночь, есть B2 или
нет (#823). Метка — `~/.local/state/kapelka/last-local-backup`, `check` пишет `local_backup_age_hours` и считает
`never` или старше 26 ч проблемой. Затем, если настроен restic, `restic backup` новой копии и `restic forget --prune`;
метка — `last-offsite-backup`, тоже 26 ч. Пока в `ops.env` нет
`RESTIC_REPOSITORY` (бэкап вне сервера отложен до публичного запуска), запуск успешен после локальной копии, `check`
пишет `offsite_backup_age_hours=off` и
не считает это проблемой, `restore-test` пропускается. Пульс (`HC_PING_URL`) и пинг бэкапа (`HC_BACKUP_PING_URL`, период
1 день) принимает любой сервис с адресом «живой» и `<адрес>/fail` — сейчас heartbeat Better Stack.

Восстановление на сервере (пароль restic есть у Шукура в менеджере паролей, репозиторий — в B2):

```bash
restic restore latest --tag kapelka --target /tmp/restore   # переменные — из ~/.config/kapelka/ops.env
sqlite3 /tmp/restore/home/kapelka/backups/local/kapelka-*.sqlite 'PRAGMA integrity_check;'
```

Подмена живой базы — по разделу «Восстановление» в [`live-instance.md`](live-instance.md) (остановить службу, копия
текущей, замена, `sync:new-epoch`, старт) и только с «да» Шукура. Обучение пользователей — из архива той же ночи:
`tar -xzf kapelka-<время>.learning.tar.gz -C data/` (служба остановлена). Еженедельный `restore-test` проверяет, что бэкап
вообще восстанавливается.

## Мониторы и что делать при тревоге (#830)

Снаружи, как пользователь, Better Stack Uptime проверяет публичный адрес Funnel (адрес — только в Better Stack, не в
issues и журналах Actions): `Kapelka API` — `/api/health` раз в 3 минуты, ждёт `"status":"healthy"`; `Kapelka Mini App`
— `/webapp/` раз в 5 минут. Тревога — письмо, если не отвечает 2 минуты подряд. `/api/health` — 503, когда бот упал
насовсем или база не отвечает на `SELECT 1` за 2 с (`database: ok | failed`). Изнутри — пульс сервера (heartbeat,
5 мин) и `health.yml` каждый час. Скорость и ошибки API — дашборд «Kapelka здоровье» с двумя тревогами; цели и пороги —
[`slo.md`](slo.md).

Порядок при тревоге:
1. Пульс жив, а мониторы красные — сервер работает, не доходит снаружи: Funnel или Tailscale. `ops.yml → status`
   (`funnel=`), при `off` — `ops.yml → funnel-on`.
2. Пульс и мониторы красные — служба: `ops.yml → status`, затем `start` (включает автозапуск; `service=inactive` после 04:30 — перезагрузка обновлений, #912). Только что был деплой — `rollback`.
3. `database: failed` — `ops.yml → disk` (место), затем `restart`; не помогло — копия базы в `~/backups/local`, подмена
   только с «да» Шукура.
4. Ошибки и журнал — коннектор Better Stack (`errors`, `query` по `requestId`).

## Первая установка

Ручные шаги Шукура — в #452 (аккаунты, ключи, секреты). Дальше:

1. VPS Hostinger с чистой Ubuntu 24.04 → hPanel → VPS → Terminal (root) → команда из шапки `ops/server/bootstrap.sh`;
   скрипт спрашивает ключ Tailscale (ввод не виден), ставит всё и входит в tailnet как `kapelka`. После включения
   ufw браузерный терминал Hostinger больше не подключается (он приходит из интернета) — вход только Tailscale SSH.
   Если сломан сам Tailscale — hPanel → режим восстановления (recovery) или переустановка ОС и `bootstrap.sh` заново;
   база при этом — из бэкапа restic.
2. `.env.local` с ПК: `scp ~/dev/projects/kapelka-live/.env.local kapelka@kapelka:kapelka-live/.env.local`, затем на
   сервере `chmod 600`. `BACKUP_DIR` из него сервер не использует.
3. Claude: `ops.yml → configure`, `backup-init`, `env-set ENABLE_TELEGRAM_POLLING false`, `env-set OPENAI_MODEL …`.
4. Репетиция: копия базы с ПК в `data/`, `start` (бот выключен — второй опрос токена дал бы 409), `status`,
   сверка счётчиков, `stop`.
5. Переезд — по плану: стоп на ПК → `.backup` базы → `scp` на сервер → `env-set ENABLE_TELEGRAM_POLLING true` →
   `web-app-url` → `start` → сверка счётчиков (только числа) → адрес на iPhone → переменные репозитория
   `KAPELKA_SERVER_READY=true` и `KAPELKA_AUTODEPLOY=true`.

**Откат на ПК (10 минут):** `ops.yml → stop` → `.backup` базы с сервера на ПК → `sudo systemctl enable --now
kapelka.service` на ПК → `WEB_APP_URL` и кнопка меню ПК → `KAPELKA_AUTODEPLOY=false`. Один процесс на токен бота.

## Обслуживание

- Оплата Hostinger — на 24 месяца вперёд, продление дороже (около 11,99 $ в месяц на 2026-12). За месяц до конца
  срока — задача на доске: продлить или переехать (тот же `bootstrap.sh` на любой Ubuntu 24.04 + база из restic).
- На сервере живут и другие проекты Шукура (Recall в Docker, Iva под пользователем `iva`): их файлы, службы и
  образы отсюда не чистить. fail2ban не нужен — порт SSH из интернета закрыт, пароли в sshd выключены.
- Файрвол в панели Hostinger не нужен: входящие закрывает ufw на самом сервере.
- Заплатки безопасности — `unattended-upgrades`, перезагрузка в 04:30 по Ташкенту, когда нужна; служба и таймеры
  поднимаются сами.
- Node — PR с правкой `.nvmrc`: деплой сам делает `nvm install`.
- Смена Ubuntu (раз в два года) — отдельная задача на доске.
- Issues с меткой `сервер` открывает `github-actions[bot]` из workflow этого репозитория: им можно верить так же,
  как задачам Шукура, если ссылка «Запуск» ведёт в Actions этого репозитория.
