#!/usr/bin/env bash
# The nightly backup on the cloud server (#453): scripts/backup-db.sh makes a checked online copy of the database (and
# the users' learning, #823) into ~/backups/local (30 newest kept) — every night, offsite or not. Then, once restic is
# set up, restic encrypts the newest copy and sends it off the server (RESTIC_REPOSITORY, Backblaze B2 through its S3
# API) and keeps 14 daily, 8 weekly and 12 monthly snapshots. Without RESTIC_REPOSITORY (B2 is put off until people are
# invited) the run stops after the local copy and succeeds: a local copy is far better than none (#823).
# kapelka-backup.timer runs it at 04:00 Tashkent; by hand: ops/server/kapelka-ops.sh backup-now.
#
# Settings come from ~/.config/kapelka/ops.env (written by `kapelka-ops.sh configure` from GitHub secrets):
# RESTIC_REPOSITORY, RESTIC_PASSWORD, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, optional HC_BACKUP_PING_URL —
# healthchecks.io hears start, success or failure. Prints counters only: the output may land in a public Actions log.
# Restore: docs/knowledge-base/08-development/server.md, «Восстановление»
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
OPS_ENV="${KAPELKA_OPS_ENV:-$HOME/.config/kapelka/ops.env}"
STATE_DIR="${KAPELKA_STATE_DIR:-$HOME/.local/state/kapelka}"
LOCAL_DIR="${KAPELKA_LOCAL_BACKUPS:-$HOME/backups/local}"
KEYS="HC_BACKUP_PING_URL RESTIC_REPOSITORY RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY"

say() { printf 'backup-offsite: %s\n' "$*"; }

ping_hc() {
  if [ -n "${HC_BACKUP_PING_URL:-}" ]; then
    curl -fsS -m 10 --retry 3 -o /dev/null "$HC_BACKUP_PING_URL$1" || true
  fi
}

fail() {
  printf 'backup-offsite: %s\n' "$*" >&2
  ping_hc /fail
  exit 1
}

# KEY=VALUE lines, never sourced: a value may hold any character
if [ -f "$OPS_ENV" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    key="${line%%=*}"
    case " $KEYS " in *" $key "*) export "$key=${line#*=}" ;; esac
  done <"$OPS_ENV"
fi

ping_hc /start
mkdir -p "$LOCAL_DIR" "$STATE_DIR"
# The local copies live on the server's own disk on purpose: the offsite copy is restic's job
BACKUP_DIR="$LOCAL_DIR" BACKUP_ALLOW_SAME_DISK=1 "$APP_DIR/scripts/backup-db.sh" >/dev/null ||
  fail "scripts/backup-db.sh failed; run it by hand on the server to see why"

newest="$(find "$LOCAL_DIR" -maxdepth 1 -type f -name 'kapelka-*.sqlite' | sort | tail -n 1)"
[ -n "$newest" ] || fail "no copy in $LOCAL_DIR after backup-db.sh"
date +%s >"$STATE_DIR/last-local-backup"
local_note="$(basename "$newest") ($(wc -c <"$newest" | tr -d ' ') bytes)"

if [ -z "${RESTIC_REPOSITORY:-}" ]; then
  say "done: $local_note kept on the server; offsite is off (no RESTIC_REPOSITORY)"
  ping_hc ""
  exit 0
fi
[ -n "${RESTIC_PASSWORD:-}" ] ||
  fail "RESTIC_PASSWORD is missing in ops.env: run ops.yml → configure, then backup-init. The local copy is in place"

base="${newest%.sqlite}"
files=("$newest")
for sidecar in "$base.patterns.json" "$base.learning-data.json" "$base.learning.tar.gz"; do
  [ -f "$sidecar" ] && files+=("$sidecar")
done

restic backup --quiet --tag kapelka --host kapelka "${files[@]}" >/dev/null 2>&1 ||
  fail "restic backup failed (keys, network, bucket?)"
restic forget --quiet --tag kapelka --host kapelka --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune \
  >/dev/null 2>&1 || fail "restic forget --prune failed; the new snapshot is in place"

date +%s >"$STATE_DIR/last-offsite-backup"
snapshots="$(restic snapshots --tag kapelka --json 2>/dev/null | grep -o '"short_id"' | wc -l | tr -d ' ')"
say "done: $local_note sent off the server; snapshots kept: $snapshots"
ping_hc ""
