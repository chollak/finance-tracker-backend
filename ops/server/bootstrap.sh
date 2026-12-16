#!/usr/bin/env bash
# Brings a fresh Ubuntu 24.04 VPS (Hostinger KVM 1, decision 2026-12-06) to the state the live instance needs (#453), as
# root. Safe to run again: each step checks before it changes anything. Steps and reasons:
# docs/knowledge-base/08-development/server.md
#
# First run — the browser terminal of the VPS (Hostinger hPanel → VPS → Terminal, logged in as root), one command:
#
#   curl -fsSL https://raw.githubusercontent.com/chollak/finance-tracker-backend/main/ops/server/bootstrap.sh -o /root/kapelka-bootstrap.sh && bash /root/kapelka-bootstrap.sh
#
# It asks for the Tailscale auth key without echoing it, so the key stays out of the screen, the shell history, the chat
# and the repository (TS_AUTHKEY=… in the environment works too). Keep the tab open until «done» (10–15 minutes); if the
# tab closes, run the same command again. Once the firewall is on, the browser terminal (it comes from the internet)
# stops working: the way in is Tailscale SSH.
#
# Later runs — GitHub Actions, ops.yml → bootstrap: the user kapelka may run /usr/local/sbin/kapelka-bootstrap as
# root, which updates the root-owned copy /opt/kapelka-ops to origin/main and runs this file from there. Code in main is
# trusted to run as root on the server: main takes only reviewed PRs.
#
# What it does: hostname, Tashkent time, packages, 2 GB swap, journald limits, unattended security upgrades with a
# reboot at 04:30, Tailscale with SSH and tag:kapelka-server, ufw (nothing in from the internet), sshd without
# passwords, the user kapelka with a narrow sudo, nvm + Node from .nvmrc, the live copy, its build, the systemd units,
# `tailscale serve`. It never starts kapelka.service: two processes on one bot token conflict (409) while the PC runs —
# the service starts on the move, `kapelka-ops.sh start`.
set -euo pipefail

REPO_URL="https://github.com/chollak/finance-tracker-backend.git"
OPS_DIR="/opt/kapelka-ops"
KAPELKA_USER="kapelka"
KAPELKA_HOME="/home/$KAPELKA_USER"
APP_DIR="$KAPELKA_HOME/kapelka-live"
HOST_NAME="${KAPELKA_HOSTNAME:-kapelka}"
TS_TAG="tag:kapelka-server"
NVM_VERSION="v0.40.3"
SWAP_FILE="/swapfile"
SWAP_SIZE="2G"

say() { printf '\nbootstrap: %s\n' "$*"; }
fail() {
  printf 'bootstrap: %s\n' "$*" >&2
  exit 1
}

[ "$(id -u)" = "0" ] || fail "run as root"
. /etc/os-release
[ "${VERSION_ID:-}" = "24.04" ] || say "WARNING: written for Ubuntu 24.04, this is ${PRETTY_NAME:-unknown}"

export DEBIAN_FRONTEND=noninteractive

# A fresh VPS runs unattended-upgrades right after boot and holds the apt locks for minutes; apt-get then fails
# («Could not get lock»). Wait for it (up to 20 minutes), and let apt itself wait for the dpkg lock as well
wait_apt() {
  local waited=0
  while pgrep -x apt-get >/dev/null || pgrep -x apt >/dev/null || pgrep -x dpkg >/dev/null \
    || pgrep -f /usr/bin/unattended-upgrade >/dev/null; do
    [ "$waited" -eq 0 ] && say "waiting for Ubuntu's own updates to finish (apt is busy)"
    [ "$waited" -ge 1200 ] && fail "apt is still busy after 20 minutes; run this script again later"
    sleep 10
    waited=$((waited + 10))
  done
}
APT_WAIT=(-o DPkg::Lock::Timeout=600)

# The key is asked once, before the re-exec below, and passed on in the environment. Not needed once in the tailnet
if [ -z "${TS_AUTHKEY:-}" ] && [ -t 0 ] && ! { command -v tailscale >/dev/null && tailscale status >/dev/null 2>&1; }; then
  read -rsp "Tailscale auth key (tskey-auth-…, not shown): " TS_AUTHKEY
  echo
fi
export TS_AUTHKEY="${TS_AUTHKEY:-}"

# Runs the rest from the root-owned clone, so the unit templates and this script come from the same commit of main
SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ "$SELF_DIR" != "$OPS_DIR/ops/server" ]; then
  say "packages for the clone"
  wait_apt
  apt-get "${APT_WAIT[@]}" update -qq
  apt-get "${APT_WAIT[@]}" install -y -qq git ca-certificates curl >/dev/null
  if [ -d "$OPS_DIR/.git" ]; then
    git -C "$OPS_DIR" fetch --quiet origin main
    git -C "$OPS_DIR" reset --quiet --hard origin/main
  else
    git clone --quiet --branch main "$REPO_URL" "$OPS_DIR"
  fi
  exec bash "$OPS_DIR/ops/server/bootstrap.sh" "$@"
fi

as_kapelka() {
  sudo -u "$KAPELKA_USER" -H bash -c "$1"
}

step_system() {
  say "hostname $HOST_NAME, time zone Asia/Tashkent"
  hostnamectl set-hostname "$HOST_NAME"
  timedatectl set-timezone Asia/Tashkent

  say "packages"
  wait_apt
  apt-get "${APT_WAIT[@]}" update -qq
  apt-get "${APT_WAIT[@]}" install -y -qq git curl ca-certificates build-essential python3 sqlite3 restic jq ufw \
    unattended-upgrades apt-listchanges >/dev/null

  if [ ! -f "$SWAP_FILE" ]; then
    say "swap $SWAP_SIZE"
    fallocate -l "$SWAP_SIZE" "$SWAP_FILE"
    chmod 600 "$SWAP_FILE"
    mkswap "$SWAP_FILE" >/dev/null
    swapon "$SWAP_FILE"
  fi
  grep -q "^$SWAP_FILE " /etc/fstab || echo "$SWAP_FILE none swap sw 0 0" >>/etc/fstab
  echo 'vm.swappiness=10' >/etc/sysctl.d/60-kapelka.conf
  sysctl -q -p /etc/sysctl.d/60-kapelka.conf

  say "journald: kept across reboots, at most 500 MB"
  mkdir -p /etc/systemd/journald.conf.d /var/log/journal
  printf '[Journal]\nStorage=persistent\nSystemMaxUse=500M\n' >/etc/systemd/journald.conf.d/60-kapelka.conf
  systemctl restart systemd-journald

  say "unattended security upgrades, reboot at 04:30 when one needs it"
  cat >/etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
CONF
  cat >/etc/apt/apt.conf.d/52kapelka-unattended <<'CONF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
CONF
  systemctl enable --now unattended-upgrades.service >/dev/null 2>&1 || true
}

step_tailscale() {
  if ! command -v tailscale >/dev/null; then
    say "installing Tailscale"
    wait_apt
    # Called inside `if`, so set -e does not stop on a failure here: check every step by hand
    curl -fsSL https://tailscale.com/install.sh | sh >/dev/null || true
    command -v tailscale >/dev/null || {
      say "ERROR: Tailscale did not install (see the apt messages above); the auth key is not used yet"
      return 1
    }
  fi
  if tailscale status >/dev/null 2>&1; then
    tailscale set --ssh --hostname="$HOST_NAME"
  elif [ -n "${TS_AUTHKEY:-}" ]; then
    say "joining the tailnet as $HOST_NAME ($TS_TAG)"
    tailscale up --authkey="$TS_AUTHKEY" --ssh --hostname="$HOST_NAME" --advertise-tags="$TS_TAG" || {
      say "ERROR: tailscale up failed (expired or used key, or a tag the policy does not allow)"
      return 1
    }
  else
    say "WARNING: not in the tailnet and no TS_AUTHKEY; ufw stays as it is. Run again with TS_AUTHKEY=…"
    return 1
  fi
}

# Only once the server is in the tailnet: ufw closes every port to the internet, SSH included
step_firewall() {
  say "ufw: nothing in from the internet, everything from the tailnet"
  ufw --force default deny incoming >/dev/null
  ufw --force default allow outgoing >/dev/null
  ufw allow in on tailscale0 >/dev/null
  # Tailscale's own port, for direct connections instead of relays
  ufw allow 41641/udp >/dev/null
  ufw --force enable >/dev/null

  # Tailscale SSH does not use sshd. sshd stays for an emergency key login over the tailnet only (ufw), no passwords.
  # sshd keeps the first value it reads: 10- goes before the 50-cloud-init.conf of Hostinger, which turns passwords on
  rm -f /etc/ssh/sshd_config.d/60-kapelka.conf
  cat >/etc/ssh/sshd_config.d/10-kapelka.conf <<'CONF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
CONF
  sshd -t && systemctl reload ssh
}

step_user() {
  if ! id "$KAPELKA_USER" >/dev/null 2>&1; then
    say "user $KAPELKA_USER"
    useradd --create-home --shell /bin/bash "$KAPELKA_USER"
  fi
  passwd --lock "$KAPELKA_USER" >/dev/null
  loginctl enable-linger "$KAPELKA_USER"

  say "sudo for $KAPELKA_USER: the app's services and this bootstrap, nothing else"
  local sudoers
  sudoers="$(mktemp)"
  {
    echo "Defaults:$KAPELKA_USER !requiretty"
    for unit in kapelka.service kapelka-backup.service; do
      for verb in start stop restart reset-failed status is-active enable disable; do
        echo "$KAPELKA_USER ALL=(root) NOPASSWD: /usr/bin/systemctl $verb $unit"
        echo "$KAPELKA_USER ALL=(root) NOPASSWD: /usr/bin/systemctl $verb --now $unit"
      done
    done
    echo "$KAPELKA_USER ALL=(root) NOPASSWD: /usr/local/sbin/kapelka-bootstrap"
    # Tailscale Funnel on, off and its state (#775): the wrapper takes nothing but these three words
    for verb in on off status; do
      echo "$KAPELKA_USER ALL=(root) NOPASSWD: /usr/local/sbin/kapelka-funnel $verb"
    done
  } >"$sudoers"
  visudo -cf "$sudoers" >/dev/null || fail "the sudoers file does not pass visudo"
  install -m 440 -o root -g root "$sudoers" /etc/sudoers.d/kapelka
  rm -f "$sudoers"

  cat >/usr/local/sbin/kapelka-bootstrap <<SCRIPT
#!/usr/bin/env bash
# Runs ops/server/bootstrap.sh of origin/main as root (#453); written by bootstrap.sh itself
set -euo pipefail
git -C $OPS_DIR fetch --quiet origin main
git -C $OPS_DIR reset --quiet --hard origin/main
exec bash $OPS_DIR/ops/server/bootstrap.sh
SCRIPT
  chmod 755 /usr/local/sbin/kapelka-bootstrap

  # Tailscale Funnel (#775): the tailnet name, reachable from the internet, for people without Tailscale. The mark
  # /etc/kapelka/funnel keeps it on through a bootstrap again. Prints on/off only, never the address
  cat >/usr/local/sbin/kapelka-funnel <<'SCRIPT'
#!/usr/bin/env bash
# Tailscale Funnel of the app (#775); written by bootstrap.sh
set -euo pipefail
MARK=/etc/kapelka/funnel
TARGET=http://127.0.0.1:3000
case "${1:-}" in
  on)
    # Without the policy's funnel attribute the CLI waits for a consent in the browser: not here (#778)
    if ! timeout 60 tailscale funnel --bg --https=443 "$TARGET" >/dev/null 2>&1; then
      echo "funnel refused: the tailnet policy needs nodeAttrs {target: [tag:kapelka-server], attr: [funnel]}" >&2
      exit 1
    fi
    mkdir -p /etc/kapelka
    touch "$MARK"
    echo on ;;
  off)
    rm -f "$MARK"
    tailscale funnel --https=443 off >/dev/null 2>&1 || true
    tailscale serve --bg --https=443 "$TARGET" >/dev/null
    echo off ;;
  status)
    # The serve config as JSON: AllowFunnel maps host:port to true while it is open to the internet
    if tailscale funnel status --json 2>/dev/null | jq -e '(.AllowFunnel // {}) | to_entries | any(.value)' >/dev/null; then
      echo on
    else
      echo off
    fi ;;
  *)
    echo "usage: kapelka-funnel on|off|status" >&2
    exit 64 ;;
esac
SCRIPT
  chmod 755 /usr/local/sbin/kapelka-funnel
  chown -R root:root "$OPS_DIR"
}

step_app() {
  if [ ! -s "$KAPELKA_HOME/.nvm/nvm.sh" ]; then
    say "nvm $NVM_VERSION"
    as_kapelka "curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/$NVM_VERSION/install.sh | PROFILE=/dev/null bash >/dev/null"
  fi
  if [ ! -d "$APP_DIR/.git" ]; then
    say "the live copy in $APP_DIR"
    as_kapelka "git clone --quiet --branch main $REPO_URL $APP_DIR"
  fi
  say "Node from .nvmrc"
  as_kapelka "set +u; . ~/.nvm/nvm.sh; cd $APP_DIR && nvm install \"\$(cat .nvmrc)\" >/dev/null"
  as_kapelka "mkdir -p ~/backups/local ~/.local/state/kapelka ~/.config/kapelka && chmod 700 ~/.config/kapelka"
  if [ ! -f "$APP_DIR/dist/index.js" ]; then
    say "first build (npm ci also builds the web app; a few minutes)"
    as_kapelka "cd $APP_DIR && scripts/nvm-exec.sh npm ci --include=dev >/dev/null && scripts/nvm-exec.sh npm run build >/dev/null"
    as_kapelka "cd $APP_DIR && git tag --force live-good HEAD >/dev/null"
  fi
}

step_units() {
  say "systemd units"
  local unit
  sed -e "s#__USER__#$KAPELKA_USER#g" -e "s#__APP_DIR__#$APP_DIR#g" \
    "$OPS_DIR/ops/live/kapelka.service" >/etc/systemd/system/kapelka.service
  for unit in kapelka-backup.service kapelka-backup.timer kapelka-pulse.service kapelka-pulse.timer; do
    sed -e "s#__USER__#$KAPELKA_USER#g" -e "s#__APP_DIR__#$APP_DIR#g" \
      "$OPS_DIR/ops/server/$unit" >"/etc/systemd/system/$unit"
  done
  systemctl daemon-reload
  systemctl enable --now kapelka-backup.timer kapelka-pulse.timer >/dev/null 2>&1
  # kapelka.service is enabled by `kapelka-ops.sh start` on the move, never here
}

step_serve() {
  # Funnel switched on by ops.yml stays on (#775): the same name, open to the internet as well
  if [ -f /etc/kapelka/funnel ]; then
    say "tailscale funnel: HTTPS on the tailnet name, open to the internet → 127.0.0.1:3000"
    tailscale funnel --bg --https=443 http://127.0.0.1:3000 >/dev/null
    return
  fi
  say "tailscale serve: HTTPS on the tailnet name → 127.0.0.1:3000"
  tailscale serve --bg --https=443 http://127.0.0.1:3000 >/dev/null
}

main() {
  step_system
  step_user
  step_app
  step_units
  local in_tailnet=yes
  if step_tailscale; then
    step_firewall
    step_serve
  else
    in_tailnet=no
  fi
  if [ "$in_tailnet" = no ]; then
    say "NOT FINISHED: the server is not in the tailnet. Run the same command again (it asks for a key);" \
      "everything already done is skipped"
    exit 1
  fi
  say "done. .env.local: $([ -f "$APP_DIR/.env.local" ] && echo present || echo 'missing — copy it from the PC (server.md)');" \
    "kapelka.service: $(systemctl is-enabled kapelka.service 2>/dev/null || echo disabled)"
}

main "$@"
