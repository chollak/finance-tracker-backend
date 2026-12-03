#!/usr/bin/env bash
# Builds Kapelka and runs its tests on an iPhone simulator. Picks the first available iPhone unless one is named:
#
#   ios/scripts/test.sh
#   KAPELKA_SIMULATOR="iPhone 17 Pro" ios/scripts/test.sh
#   KAPELKA_SIMULATOR="iPhone SE (3rd generation)" ios/scripts/test.sh   # any iOS simulator, by name or UDID
#
# Exit code: 0 — the tests are green; 1 — the project holds a Team ID; 2 — the tests did not run: no Xcode, no such
# simulator or no test ran at all; anything else is xcodebuild's own (65 — red tests or a failed build).
set -euo pipefail

cd "$(dirname "$0")/.."

# Picking a team in Xcode writes the Team ID into the project; it belongs in Config/Signing.local.xcconfig
if grep -Eq 'DEVELOPMENT_TEAM = [A-Z0-9]{10};' Kapelka.xcodeproj/project.pbxproj; then
  echo "project.pbxproj holds a Team ID: put it into Config/Signing.local.xcconfig," \
    "then git checkout ios/Kapelka.xcodeproj/project.pbxproj" >&2
  exit 1
fi

did_not_run() {
  echo "$1" >&2
  echo "ios/scripts/test.sh: the tests did not run (exit 2)." >&2
  exit 2
}

if ! listing="$(xcrun simctl list devices available)"; then
  did_not_run "Xcode cannot list simulators: install Xcode and point xcode-select at it."
fi
# Every iOS simulator, one per line: "UDID<tab>name<tab>iOS version". The name may hold brackets of its own:
# "    iPhone SE (3rd generation) (5E3D…) (Shutdown)" under "-- iOS 26.0 --" → "5E3D…<tab>iPhone SE (3rd generation)<tab>26.0"
simulators="$(printf '%s\n' "$listing" | awk '
  /^-- / { ios = ($2 == "iOS") ? $3 : ""; next }
  ios == "" { next }
  {
    line = $0
    sub(/^ +/, "", line); sub(/ +$/, "", line)
    sub(/ \([^()]*\)$/, "", line)
    udid = line; sub(/.* \(/, "", udid); sub(/\)$/, "", udid)
    if (length(udid) != 36 || udid !~ /^[0-9A-Fa-f]+-[0-9A-Fa-f]+-[0-9A-Fa-f]+-[0-9A-Fa-f]+-[0-9A-Fa-f]+$/) next
    name = substr(line, 1, length(line) - length(udid) - 3)
    print udid "\t" name "\t" ios
  }')"

device="${KAPELKA_SIMULATOR:-}"
if [ -z "$device" ]; then
  udid="$(printf '%s\n' "$simulators" | awk -F '\t' '$2 ~ /^iPhone/ { print $1; exit }')"
  [ -n "$udid" ] || did_not_run "No iPhone simulator. Xcode → Settings → Components: install the iOS simulator."
  destination="platform=iOS Simulator,id=$udid"
else
  # A UDID in any case, passed on as Xcode lists it; a name exactly, brackets and all. A name becomes a UDID too:
  # xcodebuild reads `name=` as the latest iOS only and finds no simulator of an older one. Of several with one name
  # the newest iOS wins
  udid="$(printf '%s\n' "$simulators" | awk -F '\t' -v want="$device" '
    toupper($1) == toupper(want) { print $1; found = 1; exit }
    $2 == want {
      split($3, v, "."); rank = v[1] * 1000 + v[2]
      if (best == "" || rank > top) { best = $1; top = rank }
    }
    END { if (!found && best != "") print best }')"
  if [ -n "$udid" ]; then
    destination="platform=iOS Simulator,id=$udid"
  else
    did_not_run "No simulator \"$device\" (KAPELKA_SIMULATOR). Available:
$(printf '%s\n' "$simulators" | awk -F '\t' 'NF == 3 { print "  " $2 " (iOS " $3 ", " $1 ")" }')"
  fi
fi

output="$(mktemp "${TMPDIR:-/tmp}/kapelka-test.XXXXXX")"
trap 'rm -f "$output"' EXIT

# One run per simulator (#563): a second xcodebuild on it installs the app again and kills the first run's test host —
# «Test crashed with signal kill» on whichever test runs then. Runs of this script from any copy of the project queue
# on a lock named after the simulator, in a folder all of them share (not $TMPDIR: a sandbox gives each its own); the
# lock goes with the last process that holds its descriptor: the script, or `tee` while xcodebuild still writes to it
# after the script was killed. An xcodebuild started on it without the script is waited out too. The wait has an end:
# KAPELKA_WAIT_SECONDS, 20 minutes unless set. KAPELKA_POLL_SECONDS — how often the lock and xcodebuild are looked at
# again, 2 s unless set (its tests set less, #582)
wait_seconds="${KAPELKA_WAIT_SECONDS:-1200}"
poll_seconds="${KAPELKA_POLL_SECONDS:-2}"
deadline=$((SECONDS + wait_seconds))
busy() {
  did_not_run "Simulator $udid is still busy after $wait_seconds s: name another simulator in KAPELKA_SIMULATOR."
}
# lockf on macOS, flock on Linux, where CI runs the script's tests: the same lock on one descriptor, taken only if free.
# Tried every poll_seconds rather than with lockf -t, which keeps a CPU core busy the whole wait
lock() {
  if command -v lockf > /dev/null; then
    lockf -s -t 0 9
  else
    flock -n 9
  fi
}
lock_dir="${KAPELKA_LOCK_DIR:-/private/tmp}"
exec 9> "$lock_dir/kapelka-simulator-$udid.lock"
if ! lock; then
  echo "Simulator $udid is busy with another run of ios/scripts/test.sh: waiting for it to end." >&2
  until lock; do
    [ "$SECONDS" -lt "$deadline" ] || busy
    sleep "$poll_seconds"
  done
fi
if other="$(pgrep -if "xcodebuild.*id=$udid")"; then
  echo "Simulator $udid is busy with another xcodebuild ($(printf '%s' "$other" | tr '\n' ' ' | sed 's/ $//')):" \
    "waiting for it to end." >&2
  while pgrep -if "xcodebuild.*id=$udid" > /dev/null; do
    [ "$SECONDS" -lt "$deadline" ] || busy
    sleep "$poll_seconds"
  done
fi

# After a red run xcodebuild would spend minutes on `simctl diagnose`, which looks like a hang (#339): never collect it.
# xcodebuild does not get the lock's descriptor: a build service it leaves running would hold the lock after the run
set +e
xcodebuild test \
  -project Kapelka.xcodeproj \
  -scheme Kapelka \
  -destination "$destination" \
  -derivedDataPath DerivedData \
  -collect-test-diagnostics never \
  "$@" 9>&- 2>&1 | tee "$output"
code="${PIPESTATUS[0]}"
set -e
[ "$code" -eq 0 ] || exit "$code"

# A filter that matches nothing is green to xcodebuild: "Executed 0 tests", "** TEST SUCCEEDED **" (#425). XCTest
# prints "Executed 0 tests" in a full run too: the tests are Swift Testing's, "Test run with N tests"
if ! grep -Eq 'Executed [1-9][0-9]* tests?,|Test run with [1-9][0-9]* tests?' "$output"; then
  did_not_run "No test ran: xcodebuild is green, but nothing matched (check -only-testing)."
fi
