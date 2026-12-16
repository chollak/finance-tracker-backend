#!/usr/bin/env bash
# Operations on the cloud server (#453): the one entry point that GitHub Actions calls over Tailscale SSH as the user
# kapelka, in the live copy /home/kapelka/kapelka-live. A fixed list of actions, no arbitrary commands:
#
#   ops/server/kapelka-ops.sh deploy [sha]   pull main, build, restart, check health; on failure roll back by itself
#   ops/server/kapelka-ops.sh rollback       back to the build before the last deploy (one step)
#   ops/server/kapelka-ops.sh status         key=value lines: service, health, commit, disk, backup age, updates
#   ops/server/kapelka-ops.sh check          status, then exit 1 listing every problem (health.yml)
#   ops/server/kapelka-ops.sh start|stop|restart
#   ops/server/kapelka-ops.sh backup-now | backup-init | restore-test
#   ops/server/kapelka-ops.sh configure      KEY=VALUE lines of ops.env on stdin (secrets of the backup and pulse)
#   ops/server/kapelka-ops.sh env-set KEY VALUE   one non-secret setting in .env.local (an allow-list)
#   ops/server/kapelka-ops.sh web-app-url    WEB_APP_URL and the bot's menu button from this server's tailnet name
#   ops/server/kapelka-ops.sh metrics        the app's counters of the last 8 days (#703): `day name value`, numbers only
#   ops/server/kapelka-ops.sh funnel-on|funnel-off   Tailscale Funnel: the Mini App's address open to the internet (#775)
#   ops/server/kapelka-ops.sh disk | pulse | bootstrap
#
# Everything it prints lands in the public Actions log: statuses and counters only. Never the journal, never a value
# from .env.local or ops.env, never the tailnet address, never a sum or a record. Steps and reasons:
# docs/knowledge-base/08-development/server.md
#
# Exit codes of deploy: 0 deployed and healthy; 2 failed and rolled back, healthy on the old build; 3 failed and the
# rollback failed too — the server needs a look (health.yml and the pulse report it as well).
#
# Overrides (for the tests on a scratch clone):
#   KAPELKA_SERVICE      the systemd unit (default kapelka.service)
#   KAPELKA_SYSTEMCTL    the systemctl command (default: sudo -n systemctl)
#   KAPELKA_LIVE_UPDATE  the update script (default scripts/live-update.sh of this copy)
#   KAPELKA_NPM          how npm runs (default scripts/nvm-exec.sh npm)
#   KAPELKA_SKIP_NVM=1   do not install the Node of the new .nvmrc
#   KAPELKA_STATE_DIR    where the state files live (default ~/.local/state/kapelka)
#   KAPELKA_OPS_ENV      the secrets file (default ~/.config/kapelka/ops.env)
#   KAPELKA_HEALTH_URL   the health URL (default http://127.0.0.1:<PORT>/api/health)
#   KAPELKA_HEALTH_ATTEMPTS, KAPELKA_HEALTH_PAUSE   polling after a restart (default 30 × 2 s)
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
SERVICE="${KAPELKA_SERVICE:-kapelka.service}"
GOOD_TAG="live-good"
STATE_DIR="${KAPELKA_STATE_DIR:-$HOME/.local/state/kapelka}"
OPS_ENV="${KAPELKA_OPS_ENV:-$HOME/.config/kapelka/ops.env}"
DATABASE="data/database.sqlite"
HEALTH_ATTEMPTS="${KAPELKA_HEALTH_ATTEMPTS:-30}"
HEALTH_PAUSE="${KAPELKA_HEALTH_PAUSE:-2}"
LOCAL_BACKUPS="$HOME/backups/local"
PRE_DEPLOY_KEEP=5
# A nightly backup older than this is a problem (a day plus the slack of a late run)
BACKUP_MAX_AGE_HOURS=26
DISK_MAX_PERCENT="${KAPELKA_DISK_MAX_PERCENT:-85}"
# Several projects share this 4 GB server: less than this free means swapping soon
MEMORY_MIN_AVAILABLE_MB=400
MEMINFO="${KAPELKA_MEMINFO:-/proc/meminfo}"
# Non-secret settings that env-set may change; the values are checked against VALUE_RE
ENV_SET_KEYS="ENABLE_TELEGRAM_POLLING OPENAI_MODEL WHISPER_MODEL OPENAI_REASONING_EFFORT LOG_LEVEL FREE_LIMITS_ENABLED OPENAI_TIMEOUT_MS OPENAI_MAX_RETRIES ADMIN_ALERTS AI_DAILY_LIMIT ALICE_SKILL_ACCOUNT"
VALUE_RE='^[A-Za-z0-9._-]{1,64}$'
# Keys that configure accepts into ops.env
OPS_ENV_KEYS="HC_PING_URL HC_BACKUP_PING_URL RESTIC_REPOSITORY RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY"
# The app's own secrets that configure writes into .env.local (#704, #705): the error tracker and Better Stack Logs;
# who may use the bot and the Mini App (#778) — Telegram ids are personal, so a secret, never env-set in the public log;
# the token of the Alice skill (#914)
APP_SECRET_KEYS="ERROR_TRACKING_DSN LOGS_SOURCE_TOKEN LOGS_INGEST_HOST ALLOWED_TELEGRAM_IDS ALICE_SKILL_TOKEN"

say() { printf 'kapelka-ops: %s\n' "$*"; }
fail() {
  printf 'kapelka-ops: %s\n' "$*" >&2
  exit 1
}

systemctl_() {
  # shellcheck disable=SC2086 # the override is a command with arguments
  ${KAPELKA_SYSTEMCTL:-sudo -n systemctl} "$@"
}

# Reading the state needs no sudo — and the pulse runs with NoNewPrivileges, where sudo cannot work
is_active() {
  # shellcheck disable=SC2086
  ${KAPELKA_SYSTEMCTL:-systemctl} is-active "$SERVICE" 2>/dev/null || true
}

# Started at boot or not (#912): a service that was only started stays down after the 04:30 reboot of the updates
is_enabled() {
  # shellcheck disable=SC2086
  ${KAPELKA_SYSTEMCTL:-systemctl} is-enabled "$SERVICE" 2>/dev/null || true
}

npm_() {
  if [ -n "${KAPELKA_NPM:-}" ]; then
    # shellcheck disable=SC2086
    $KAPELKA_NPM "$@"
  else
    "$APP_DIR/scripts/nvm-exec.sh" npm "$@"
  fi
}

# The value of KEY in .env.local, without quotes; empty when it is not there
env_value() {
  if [ -f .env.local ]; then
    sed -n "s/^$1=//p" .env.local | tail -n 1 | tr -d "\"'\r"
  fi
}

health_url() {
  local port
  port="$(env_value PORT)"
  printf '%s' "${KAPELKA_HEALTH_URL:-http://127.0.0.1:${port:-3000}/api/health}"
}

# The HTTP status of the health route, 000 when nothing answers
health_code() {
  curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$(health_url)" 2>/dev/null || true
}

# The bot's state from the health answer: running, starting, disabled, failed… or nothing
bot_state() {
  curl -s --max-time 5 "$(health_url)" 2>/dev/null | grep -o '"state":"[a-z]*"' | head -n 1 | cut -d'"' -f4 || true
}

wait_until_healthy() {
  local attempt
  for attempt in $(seq 1 "$HEALTH_ATTEMPTS"); do
    if [ "$(health_code)" = "200" ]; then
      say "healthy after $attempt attempt(s), bot: $(bot_state)"
      return 0
    fi
    sleep "$HEALTH_PAUSE"
  done
  return 1
}

# Reads ops.env as KEY=VALUE lines (never sourced: a value may hold any character) and exports the known keys
load_ops_env() {
  local key value
  [ -f "$OPS_ENV" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in '' | '#'*) continue ;; esac
    key="${line%%=*}"
    value="${line#*=}"
    case " $OPS_ENV_KEYS " in *" $key "*) export "$key=$value" ;; esac
  done <"$OPS_ENV"
}

# The number of applied migrations; 0 when the database or the table is not there yet
migration_count() {
  if [ ! -f "$DATABASE" ]; then
    echo 0
    return
  fi
  sqlite3 -init /dev/null "file:$DATABASE?mode=ro" 'SELECT count(*) FROM migrations;' 2>/dev/null </dev/null || echo 0
}

# The journal of the database file (wal since #827); ? when it cannot be read
journal_mode() {
  [ -f "$DATABASE" ] || { echo "?"; return; }
  sqlite3 -init /dev/null "file:$DATABASE?mode=ro" 'PRAGMA journal_mode;' 2>/dev/null </dev/null || echo "?"
}

record_count() {
  sqlite3 -init /dev/null "file:$1?mode=ro" 'SELECT count(*) FROM transactions;' 2>/dev/null </dev/null || echo "?"
}

short_head() { git rev-parse --short HEAD; }

good_commit() {
  git rev-parse --quiet --verify --short "refs/tags/$GOOD_TAG^{commit}" 2>/dev/null || true
}

# After a rollback the copy sits on a detached commit, and live-update.sh runs only on main
ensure_on_main() {
  local branch
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    fail "the live copy has local changes (git status); nothing was deployed"
  fi
  branch="$(git symbolic-ref --quiet --short HEAD || true)"
  if [ "$branch" != "main" ]; then
    say "back to main from ${branch:-a detached commit}"
    git switch --quiet main
  fi
}

# The Node of the incoming .nvmrc: live-update.sh only checks that it is there
install_node() {
  local wanted
  [ "${KAPELKA_SKIP_NVM:-}" = "1" ] && return 0
  wanted="$(git show origin/main:.nvmrc 2>/dev/null | tr -d '[:space:]')"
  [ -n "$wanted" ] || return 0
  # nvm reads unset variables
  (
    set +u
    export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
    # shellcheck source=/dev/null
    . "$NVM_DIR/nvm.sh"
    nvm install "$wanted" >/dev/null
  ) || fail "nvm install $wanted failed; nothing was deployed"
}

# An online copy of the database just before an update: the last resort if a migration goes wrong and its revert too
pre_deploy_copy() {
  local stamp
  [ -f "$DATABASE" ] || return 0
  mkdir -p data/backups
  stamp="$(date +%Y%m%d-%H%M%S)"
  sqlite3 -init /dev/null "$DATABASE" ".timeout 30000" ".backup 'data/backups/pre-deploy-$stamp.sqlite'" </dev/null ||
    fail "the copy of the database before the deploy failed; nothing was deployed"
  # shellcheck disable=SC2012 # names are ours, no spaces
  ls -1 data/backups/pre-deploy-*.sqlite 2>/dev/null | sort -r | tail -n +$((PRE_DEPLOY_KEEP + 1)) | xargs -r rm -f
}

# Back to commit $1 after migrations beyond count $2 are reverted with the code that applied them
roll_back_to() {
  local target="$1" before="$2" now extra i
  now="$(migration_count)"
  extra=$((now - before))
  if [ "$extra" -gt 0 ]; then
    say "reverting $extra migration(s) with the new code first"
    systemctl_ stop "$SERVICE" || true
    for i in $(seq 1 "$extra"); do
      npm_ run --silent migration:revert >/dev/null 2>&1 ||
        fail "migration:revert $i of $extra failed; the service is stopped and the database untouched by the rest." \
          "Copy before the deploy: data/backups/pre-deploy-*.sqlite (newest). See server.md, «Откат вручную»"
    done
  fi
  say "switching to $target"
  git switch --quiet --detach "$target"
  npm_ ci --include=dev >/dev/null 2>&1 || fail "npm ci of $target failed during the rollback"
  npm_ run --silent build >/dev/null 2>&1 || fail "the build of $target failed during the rollback"
  systemctl_ reset-failed "$SERVICE" 2>/dev/null || true
  systemctl_ restart "$SERVICE" || fail "the restart on $target failed during the rollback"
  wait_until_healthy || fail "no healthy answer on $target after the rollback either"
  git tag --force "$GOOD_TAG" HEAD >/dev/null
}

action_deploy() {
  local sha="${1:-}" good before
  mkdir -p "$STATE_DIR"
  ensure_on_main
  git fetch --quiet origin main
  install_node
  good="$(good_commit)"
  before="$(migration_count)"
  printf '%s\n' "$good" >"$STATE_DIR/previous-good"
  printf '%s\n' "$before" >"$STATE_DIR/migrations-before-deploy"
  pre_deploy_copy
  say "deploying ${sha:0:7} (live now $(short_head), last good ${good:-none}, migrations $before)"

  local service="$SERVICE" systemctl="${KAPELKA_SYSTEMCTL:-sudo -n systemctl}"
  # enable as well (#912): the service must come back by itself after a reboot
  if LIVE_RESTART_CMD="$systemctl reset-failed $service || true; $systemctl enable $service; $systemctl restart $service" \
    LIVE_HEALTH_URL="$(health_url)" \
    "${KAPELKA_LIVE_UPDATE:-$APP_DIR/scripts/live-update.sh}" >"$STATE_DIR/last-deploy.log" 2>&1; then
    say "deployed $(short_head), healthy, migrations $(migration_count)"
    return 0
  fi
  # The update's own output may hold a path or a version, nothing secret, but it is long: only its last lines
  tail -n 5 "$STATE_DIR/last-deploy.log" | sed 's/^/  | /'
  if [ -z "$good" ]; then
    say "the deploy failed and there is no $GOOD_TAG to roll back to"
    exit 3
  fi
  say "the deploy failed; rolling back to $good"
  if (roll_back_to "$good" "$before"); then
    say "rolled back to $good, healthy"
    exit 2
  fi
  say "the rollback failed too"
  exit 3
}

action_rollback() {
  local target before
  target="$(cat "$STATE_DIR/previous-good" 2>/dev/null || true)"
  before="$(cat "$STATE_DIR/migrations-before-deploy" 2>/dev/null || true)"
  [ -n "$target" ] || fail "no deploy recorded with a previous good build; nothing to roll back to"
  [[ "$before" =~ ^[0-9]+$ ]] || before="$(migration_count)"
  if [ "$(git rev-parse --short HEAD)" = "$target" ]; then
    say "already on $target"
    return 0
  fi
  roll_back_to "$target" "$before"
  say "rolled back to $target, healthy. The next deploy returns to main"
}

action_status() {
  local active commit branch disk avail backup_age local_age updates reboot
  active="$(is_active)"
  commit="$(short_head)"
  branch="$(git symbolic-ref --quiet --short HEAD || echo detached)"
  disk="$(df -P "$APP_DIR" | awk 'NR==2 {gsub("%","",$5); print $5}')"
  avail="$(awk '/MemAvailable/ {print int($2/1024)}' "$MEMINFO" 2>/dev/null || echo "?")"
  if [ -f "$STATE_DIR/last-offsite-backup" ]; then
    backup_age=$((($(date +%s) - $(cat "$STATE_DIR/last-offsite-backup")) / 3600))
  elif offsite_backup_configured; then
    backup_age="never"
  else
    # The offsite backup is not set up yet (Shukur put it off until the public launch): not a problem of the check
    backup_age="off"
  fi
  # The nightly copy on the server's own disk (#823): every night, offsite or not
  if [ -f "$STATE_DIR/last-local-backup" ]; then
    local_age=$((($(date +%s) - $(cat "$STATE_DIR/last-local-backup")) / 3600))
  else
    local_age="never"
  fi
  updates="$(apt-get -s upgrade 2>/dev/null | grep -c '^Inst' || true)"
  reboot="no"
  [ -f /var/run/reboot-required ] && reboot="yes"
  echo "service=${active:-unknown}"
  echo "boot=$(is_enabled | head -n 1)"
  echo "health=$(health_code)"
  echo "bot=$(bot_state)"
  echo "commit=$commit"
  echo "branch=$branch"
  echo "live_good=$(good_commit)"
  echo "migrations=$(migration_count)"
  echo "journal_mode=$(journal_mode)"
  echo "disk_used_percent=$disk"
  echo "memory_available_mb=$avail"
  echo "local_backup_age_hours=$local_age"
  echo "offsite_backup_age_hours=$backup_age"
  echo "updates_pending=$updates"
  echo "reboot_required=$reboot"
  echo "funnel=$(sudo -n /usr/local/sbin/kapelka-funnel status 2>/dev/null || echo unknown)"
}

action_check() {
  local status problems=""
  status="$(action_status)"
  printf '%s\n' "$status"
  value() { printf '%s\n' "$status" | sed -n "s/^$1=//p"; }
  [ "$(value service)" = "active" ] || problems="$problems\n- служба не запущена ($(value service))"
  [ "$(value boot)" = "enabled" ] ||
    problems="$problems\n- служба не в автозапуске ($(value boot)): после перезагрузки не поднимется, ops.yml → start"
  [ "$(value health)" = "200" ] || problems="$problems\n- /api/health ответил $(value health)"
  case "$(value bot)" in running | disabled) ;; *) problems="$problems\n- бот: $(value bot)" ;; esac
  [ "$(value branch)" = "main" ] || problems="$problems\n- копия не на main (после отката?)"
  [ "$(value disk_used_percent)" -lt "$DISK_MAX_PERCENT" ] 2>/dev/null ||
    problems="$problems\n- диск занят на $(value disk_used_percent)%"
  # «?» (no meminfo) is not a number: the comparison fails and nothing is reported
  if [ "$(value memory_available_mb)" -lt "$MEMORY_MIN_AVAILABLE_MB" ] 2>/dev/null; then
    problems="$problems\n- свободной памяти осталось $(value memory_available_mb) МБ"
  fi
  local age
  age="$(value offsite_backup_age_hours)"
  if [ "$age" = "never" ] || [ "$age" -gt "$BACKUP_MAX_AGE_HOURS" ] 2>/dev/null; then
    problems="$problems\n- бэкап вне сервера: последний $age ч назад"
  fi
  age="$(value local_backup_age_hours)"
  if [ "$age" = "never" ] || [ "$age" -gt "$BACKUP_MAX_AGE_HOURS" ] 2>/dev/null; then
    problems="$problems\n- копия базы на сервере: последняя $age ч назад"
  fi
  if [ -n "$problems" ]; then
    printf 'problems:%b\n' "$problems"
    exit 1
  fi
  echo "problems: none"
}

action_configure() {
  local tmp key line count=0 app_lines=""
  mkdir -p "$(dirname "$OPS_ENV")"
  chmod 700 "$(dirname "$OPS_ENV")"
  tmp="$(mktemp "$(dirname "$OPS_ENV")/.ops.env.XXXXXX")"
  chmod 600 "$tmp"
  while IFS= read -r line || [ -n "$line" ]; do
    key="${line%%=*}"
    case " $OPS_ENV_KEYS " in
      *" $key "*)
        # An empty secret in GitHub arrives as KEY=: it is left out, not written empty
        if [ -n "${line#*=}" ]; then
          printf '%s\n' "$line" >>"$tmp"
          count=$((count + 1))
        fi
        ;;
      *)
        case " $APP_SECRET_KEYS " in
          *" $key "*) [ -z "${line#*=}" ] || app_lines+="$line"$'\n' ;;
          *) [ -z "$line" ] || say "ignored a line with an unknown key" ;;
        esac
        ;;
    esac
  done
  mv "$tmp" "$OPS_ENV"
  say "ops.env written: $count key(s): $(cut -d= -f1 "$OPS_ENV" | tr '\n' ' ')"
  [ -z "$app_lines" ] || configure_app_secrets "$app_lines"
}

# The app's secrets into .env.local, each replacing its old line; the service restarts when one changed (#704, #705).
# Only the keys' names are printed.
configure_app_secrets() {
  local lines="$1" tmp key changed=""
  [ -f .env.local ] || fail ".env.local is missing; copy it from the PC first (server.md)"
  tmp="$(mktemp)"
  cp .env.local "$tmp"
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    key="${line%%=*}"
    grep -qxF -- "$line" "$tmp" && continue
    grep -v "^$key=" "$tmp" >"$tmp.next" || true
    printf '%s\n' "$line" >>"$tmp.next"
    mv "$tmp.next" "$tmp"
    changed+="$key "
  done <<<"$lines"
  # The file keeps its mode (cat into it, not mv over it)
  cat "$tmp" >.env.local
  rm -f "$tmp"
  if [ -z "$changed" ]; then
    say "app settings unchanged"
    return 0
  fi
  say "app settings written: $changed"
  if [ "$(is_active)" = "active" ]; then
    systemctl_ restart "$SERVICE"
    wait_until_healthy || fail "restarted with the new settings, but no healthy answer"
  fi
}

action_env_set() {
  local key="${1:-}" value="${2:-}"
  case " $ENV_SET_KEYS " in *" $key "*) ;; *) fail "env-set: $key is not one of: $ENV_SET_KEYS" ;; esac
  [[ "$value" =~ $VALUE_RE ]] || fail "env-set: the value must match $VALUE_RE"
  [ -f .env.local ] || fail ".env.local is missing; copy it from the PC first (server.md)"
  # Not sed -i: GNU and BSD spell it differently. The file keeps its mode (cat into it, not mv over it)
  local tmp
  tmp="$(mktemp)"
  grep -v "^$key=" .env.local >"$tmp" || true
  printf '%s=%s\n' "$key" "$value" >>"$tmp"
  cat "$tmp" >.env.local
  rm -f "$tmp"
  say "$key set; restart to apply"
}

action_web_app_url() {
  local name chat text
  name="$(tailscale status --json 2>/dev/null | jq -r '.Self.DNSName // empty' 2>/dev/null || true)"
  name="${name%.}"
  [ -n "$name" ] || fail "tailscale status gave no name for this server"
  chat="$(env_value MINIAPP_CHAT_ID)"
  [ -n "$chat" ] || fail "MINIAPP_CHAT_ID is empty in .env.local"
  text="$(env_value MINIAPP_MENU_TEXT)"
  # The helper prints the address; the address stays out of the public log
  npm_ run --silent miniapp:menu -- set "--url=https://$name" "--chat-id=$chat" "--menu-text=${text:-Kapelka}" \
    >/dev/null 2>&1 ||
    fail "miniapp:menu set failed"
  say "WEB_APP_URL and the menu button now point at this server; restart to apply"
}

action_backup_now() {
  "$APP_DIR/ops/server/backup-offsite.sh"
}

action_backup_init() {
  load_ops_env
  [ -n "${RESTIC_REPOSITORY:-}" ] && [ -n "${RESTIC_PASSWORD:-}" ] || fail "RESTIC_REPOSITORY or RESTIC_PASSWORD missing: run configure"
  if restic cat config >/dev/null 2>&1; then
    say "the restic repository is already initialised"
    return 0
  fi
  restic init >/dev/null 2>&1 || fail "restic init failed (keys, bucket name?)"
  say "the restic repository is initialised"
}

# Whether ops.env names a restic repository: without one there is no offsite backup to age or restore
offsite_backup_configured() {
  (load_ops_env && [ -n "${RESTIC_REPOSITORY:-}" ])
}

# Restores the newest offsite copy into a scratch folder and compares it with the live database: counters only
action_restore_test() {
  local scratch restored result live_count copy_count
  load_ops_env
  if [ -z "${RESTIC_REPOSITORY:-}" ]; then
    say "offsite backup is off (no RESTIC_REPOSITORY): nothing to restore"
    return 0
  fi
  scratch="$(mktemp -d)"
  trap 'rm -rf "$scratch"' RETURN
  restic restore latest --tag kapelka --target "$scratch" >/dev/null 2>&1 || fail "restic restore failed"
  restored="$(find "$scratch" -type f -name 'kapelka-*.sqlite' | sort | tail -n 1)"
  [ -n "$restored" ] || fail "the newest snapshot has no database file"
  result="$(sqlite3 -init /dev/null -readonly "$restored" 'PRAGMA integrity_check;' </dev/null 2>&1 || true)"
  [ "$result" = "ok" ] || fail "the restored copy fails integrity_check"
  copy_count="$(record_count "$restored")"
  live_count="$(record_count "$DATABASE")"
  say "restored $(basename "$restored"): integrity ok, records $copy_count (live now $live_count)"
}

# The counters of metrics_daily (#703): names and numbers only — calls, failures, answers by class, records by source
action_metrics() {
  sqlite3 -init /dev/null -separator ' ' "file:$DATABASE?mode=ro" \
    "SELECT day, name, value FROM metrics_daily WHERE day >= date('now', '+5 hours', '-7 days') ORDER BY day, name;" \
    2>/dev/null </dev/null || fail "metrics: the table is not readable (not migrated yet?)"
}

action_disk() {
  df -h --output=size,used,avail,pcent "$APP_DIR" | sed 's/^/  /'
  du -sh data "$LOCAL_BACKUPS" 2>/dev/null | sed 's/^/  /' || true
}

# Every 5 minutes from kapelka-pulse.timer: healthchecks.io hears «alive» or «fail»
action_pulse() {
  load_ops_env
  [ -n "${HC_PING_URL:-}" ] || return 0
  if [ "$(is_active)" = "active" ] && [ "$(health_code)" = "200" ]; then
    curl -fsS -m 10 --retry 3 -o /dev/null "$HC_PING_URL" || true
  else
    curl -fsS -m 10 --retry 3 -o /dev/null "$HC_PING_URL/fail" || true
  fi
}

main() {
  cd "$APP_DIR"
  local action="${1:-}"
  shift || true
  case "$action" in
    deploy) action_deploy "$@" ;;
    rollback) action_rollback ;;
    status) action_status ;;
    check) action_check ;;
    start)
      systemctl_ enable --now "$SERVICE"
      wait_until_healthy || fail "started, but no healthy answer"
      ;;
    stop)
      systemctl_ disable --now "$SERVICE"
      say "stopped and disabled"
      ;;
    restart)
      systemctl_ reset-failed "$SERVICE" 2>/dev/null || true
      # A restart leaves the service enabled (#912): `stop` is the only way to keep it off after a reboot
      systemctl_ enable "$SERVICE"
      systemctl_ restart "$SERVICE"
      wait_until_healthy || fail "restarted, but no healthy answer"
      ;;
    backup-now) action_backup_now ;;
    backup-init) action_backup_init ;;
    restore-test) action_restore_test ;;
    configure) action_configure ;;
    env-set) action_env_set "$@" ;;
    web-app-url) action_web_app_url ;;
    disk) action_disk ;;
    metrics) action_metrics ;;
    pulse) action_pulse ;;
    bootstrap) sudo -n /usr/local/sbin/kapelka-bootstrap ;;
    funnel-on) say "funnel=$(sudo -n /usr/local/sbin/kapelka-funnel on)" ;;
    funnel-off) say "funnel=$(sudo -n /usr/local/sbin/kapelka-funnel off)" ;;
    *) fail "unknown action '${action}'. See the header of this script" ;;
  esac
}

# Everything runs from main, which bash has read in full: a deploy may replace this file while it runs
main "$@"
exit
