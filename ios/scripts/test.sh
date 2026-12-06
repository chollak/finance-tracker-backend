#!/usr/bin/env bash
# Builds Kapelka and runs its tests on an iPhone simulator of this copy of the project:
#
#   ios/scripts/test.sh
#   ios/scripts/test.sh $(ios/scripts/affected-tests.sh)        # only the suites the branch touches
#   KAPELKA_SKIP_BUILD=1 ios/scripts/test.sh -only-testing:KapelkaTests/OutboxTests   # again, without building
#   KAPELKA_SIMULATOR="iPhone 17 Pro" ios/scripts/test.sh       # any iOS simulator, by name or UDID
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

# Every iOS simulator, one per line: "UDID<tab>name<tab>iOS version". The name may hold brackets of its own:
# "    iPhone SE (3rd generation) (5E3D…) (Shutdown)" under "-- iOS 26.0 --" → "5E3D…<tab>iPhone SE (3rd generation)<tab>26.0"
list_simulators() {
  local listing
  listing="$(xcrun simctl list devices available)" || return 1
  printf '%s\n' "$listing" | awk '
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
    }'
}

if ! simulators="$(list_simulators)"; then
  did_not_run "Xcode cannot list simulators: install Xcode and point xcode-select at it."
fi

# Arguments go to xcodebuild. Those that only choose and run tests go to the test step alone: build-for-testing
# builds every test either way, and a result bundle named twice would already exist on the second step
build_args=()
test_args=()
takes_value=""
for arg in "$@"; do
  if [ -n "$takes_value" ]; then
    test_args+=("$arg")
    takes_value=""
    continue
  fi
  case "$arg" in
    -only-testing:* | -skip-testing:* | -retry-tests-on-failure | -run-tests-until-failure)
      test_args+=("$arg") ;;
    -only-testing | -skip-testing | -only-test-configuration | -skip-test-configuration | -test-iterations | \
      -parallel-testing-enabled | -parallel-testing-worker-count | -maximum-parallel-testing-workers | \
      -test-timeouts-enabled | -default-test-execution-time-allowance | -maximum-test-execution-time-allowance | \
      -resultBundlePath | -test-repetition-relaunch-enabled)
      test_args+=("$arg")
      takes_value=1 ;;
    *)
      build_args+=("$arg") ;;
  esac
done

# Locks: lockf on macOS, flock on Linux, where CI runs the script's tests — the same lock on one descriptor, taken
# only if free. Tried every poll_seconds rather than with lockf -t, which keeps a CPU core busy the whole wait. The
# wait has an end: KAPELKA_WAIT_SECONDS, 20 minutes unless set. KAPELKA_POLL_SECONDS — how often a lock and
# xcodebuild are looked at again, 2 s unless set (its tests set less, #582). Lock files live in a folder all copies
# of the project share (not $TMPDIR: a sandbox gives each its own)
wait_seconds="${KAPELKA_WAIT_SECONDS:-1200}"
poll_seconds="${KAPELKA_POLL_SECONDS:-2}"
deadline=$((SECONDS + wait_seconds))
lock_dir="${KAPELKA_LOCK_DIR:-/private/tmp}"
try_lock() {
  if command -v lockf > /dev/null; then
    lockf -s -t 0 "$1"
  else
    flock -n "$1"
  fi
}
# take_lock <fd> <what to say while waiting> <what to say when the wait is over>
take_lock() {
  if ! try_lock "$1"; then
    echo "$2" >&2
    until try_lock "$1"; do
      [ "$SECONDS" -lt "$deadline" ] || did_not_run "$3"
      sleep "$poll_seconds"
    done
  fi
}

# Every copy of the project runs on a simulator of its own (#690): one simulator for all of them made every run after
# the first wait up to 20 minutes. It is made once, the first time a copy runs its tests, as the first iPhone of
# Xcode on its iOS, named "Kapelka <number of the copy's path>", and found by that name after. Its UDID and the
# copy's path are kept in $state_dir; a simulator whose copy is gone (a worktree removed) is deleted by the next run
# of any copy. KAPELKA_SIMULATOR names one instead — then the copies that name it take turns on it
state_dir="${KAPELKA_STATE_DIR:-$HOME/Library/Caches/Kapelka}/simulators"

prune_simulators() {
  local file udid copy
  [ -d "$state_dir" ] || return 0
  for file in "$state_dir"/*.path; do
    [ -f "$file" ] || continue
    copy="$(cat "$file")"
    [ ! -d "$copy" ] || continue
    udid="$(basename "$file" .path)"
    xcrun simctl shutdown "$udid" > /dev/null 2>&1 || true
    xcrun simctl delete "$udid" > /dev/null 2>&1 || true
    rm -f "$file"
    echo "Deleted simulator $udid: its copy $copy is gone." >&2
  done
}

# own_simulator <base UDID> <base name> <base iOS>: the UDID of this copy's simulator, made if there is none yet
own_simulator() {
  local copy key name udid runtime
  copy="$(pwd -P)"
  key="$(printf '%s' "$copy" | cksum | cut -d ' ' -f 1)"
  name="Kapelka $key"
  prune_simulators
  # Two runs of one copy at once would make two simulators of one name
  exec 8> "$lock_dir/kapelka-simulator-of-$key.lock"
  take_lock 8 "Another run of ios/scripts/test.sh is making the simulator of this copy: waiting." \
    "The simulator of this copy is still being made after $wait_seconds s."
  simulators="$(list_simulators)" || return 1
  udid="$(printf '%s\n' "$simulators" | awk -F '\t' -v want="$name" '$2 == want { print $1; exit }')"
  if [ -z "$udid" ]; then
    runtime="com.apple.CoreSimulator.SimRuntime.iOS-$(printf '%s' "$3" | tr . -)"
    udid="$(xcrun simctl create "$name" "$2" "$runtime" | tr -d '[:space:]')" || return 1
    [ -n "$udid" ] || return 1
    echo "Made simulator \"$name\" ($udid, $2, iOS $3) for this copy: $copy" >&2
  fi
  mkdir -p "$state_dir"
  printf '%s\n' "$copy" > "$state_dir/$udid.path"
  exec 8>&-
  printf '%s\n' "$udid"
}

device="${KAPELKA_SIMULATOR:-}"
if [ -z "$device" ]; then
  base="$(printf '%s\n' "$simulators" | awk -F '\t' '$2 ~ /^iPhone/ { print; exit }')"
  [ -n "$base" ] || did_not_run "No iPhone simulator. Xcode → Settings → Components: install the iOS simulator."
  base_udid="$(printf '%s' "$base" | cut -f 1)"
  base_name="$(printf '%s' "$base" | cut -f 2)"
  base_ios="$(printf '%s' "$base" | cut -f 3)"
  if ! udid="$(own_simulator "$base_udid" "$base_name" "$base_ios")" || [ -z "$udid" ]; then
    echo "Could not make a simulator for this copy: running on $base_name ($base_udid), shared with other copies." >&2
    udid="$base_udid"
  fi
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
  if [ -z "$udid" ]; then
    did_not_run "No simulator \"$device\" (KAPELKA_SIMULATOR). Available:
$(printf '%s\n' "$simulators" | awk -F '\t' 'NF == 3 { print "  " $2 " (iOS " $3 ", " $1 ")" }')"
  fi
fi
destination="platform=iOS Simulator,id=$udid"

output="$(mktemp "${TMPDIR:-/tmp}/kapelka-test.XXXXXX")"
trap 'rm -f "$output"' EXIT

# Build once, apart from the run: the build does not need the simulator, so it never waits for one, and
# KAPELKA_SKIP_BUILD=1 runs the tests again on what the last build made. Two builds into one DerivedData would lock
# each other's build database: runs of one copy take turns on a lock in it
if [ -z "${KAPELKA_SKIP_BUILD:-}" ]; then
  mkdir -p DerivedData
  exec 7> DerivedData/kapelka-build.lock
  take_lock 7 "Another run of ios/scripts/test.sh is building this copy: waiting for it to end." \
    "This copy is still being built by another run after $wait_seconds s."
  set +e
  xcodebuild build-for-testing \
    -project Kapelka.xcodeproj \
    -scheme Kapelka \
    -destination "$destination" \
    -derivedDataPath DerivedData \
    ${build_args[@]+"${build_args[@]}"} 7>&- 2>&1 | tee "$output"
  code="${PIPESTATUS[0]}"
  set -e
  exec 7>&-
  [ "$code" -eq 0 ] || exit "$code"
fi

# One run per simulator (#563): a second xcodebuild on it installs the app again and kills the first run's test host —
# «Test crashed with signal kill» on whichever test runs then. Runs queue on a lock named after the simulator; the
# lock goes with the last process that holds its descriptor: the script, or `tee` while xcodebuild still writes to it
# after the script was killed. An xcodebuild started on it without the script is waited out too
exec 9> "$lock_dir/kapelka-simulator-$udid.lock"
take_lock 9 "Simulator $udid is busy with another run of ios/scripts/test.sh: waiting for it to end." \
  "Simulator $udid is still busy after $wait_seconds s: name another simulator in KAPELKA_SIMULATOR."
if other="$(pgrep -if "xcodebuild.*id=$udid")"; then
  echo "Simulator $udid is busy with another xcodebuild ($(printf '%s' "$other" | tr '\n' ' ' | sed 's/ $//')):" \
    "waiting for it to end." >&2
  while pgrep -if "xcodebuild.*id=$udid" > /dev/null; do
    [ "$SECONDS" -lt "$deadline" ] ||
      did_not_run "Simulator $udid is still busy after $wait_seconds s: name another simulator in KAPELKA_SIMULATOR."
    sleep "$poll_seconds"
  done
fi

# After a red run xcodebuild would spend minutes on `simctl diagnose`, which looks like a hang (#339): never collect it.
# xcodebuild does not get the lock's descriptor: a build service it leaves running would hold the lock after the run
set +e
xcodebuild test-without-building \
  -project Kapelka.xcodeproj \
  -scheme Kapelka \
  -destination "$destination" \
  -derivedDataPath DerivedData \
  -collect-test-diagnostics never \
  ${build_args[@]+"${build_args[@]}"} \
  ${test_args[@]+"${test_args[@]}"} 9>&- 2>&1 | tee "$output"
code="${PIPESTATUS[0]}"
set -e
[ "$code" -eq 0 ] || exit "$code"

# A filter that matches nothing is green to xcodebuild: "Executed 0 tests", "** TEST SUCCEEDED **" (#425). XCTest
# prints "Executed 0 tests" in a full run too: the tests are Swift Testing's, "Test run with N tests"
if ! grep -Eq 'Executed [1-9][0-9]* tests?,|Test run with [1-9][0-9]* tests?' "$output"; then
  did_not_run "No test ran: xcodebuild is green, but nothing matched (check -only-testing)."
fi
