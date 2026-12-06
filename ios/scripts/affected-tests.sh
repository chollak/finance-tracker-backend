#!/usr/bin/env bash
# The test suites a branch touches, as arguments of ios/scripts/test.sh: one `-only-testing:KapelkaTests/<Suite>` per
# line. For a quick local run — the review's, or the developer's between steps; CI runs every test of the PR:
#
#   ios/scripts/test.sh $(ios/scripts/affected-tests.sh)              # changes since origin/main, commits and files
#   ios/scripts/test.sh $(ios/scripts/affected-tests.sh origin/other)
#
# Prints nothing — so test.sh runs every test — when it cannot tell: a change in ios/ outside the Swift files of
# Kapelka/ and KapelkaTests/ (the project, Config/, assets, scripts), a Swift file removed or renamed, or a change no
# test names. Markdown files in ios/ change no test. Why it picked what it picked goes to stderr.
#
# Which suites: those of a changed test file; and every suite whose file names a type, protocol, actor or top-level
# function declared at the top level of a changed Swift file (`grep -w`), an extension counting only for a type
# declared in Kapelka/. A guess from names, not from the compiler: what it misses, CI's full run finds.
set -euo pipefail

cd "$(dirname "$0")/../.."

base="${1:-origin/main}"
everything() {
  echo "affected-tests.sh: $1 — every test." >&2
  exit 0
}

fork="$(git merge-base "$base" HEAD)" || everything "no common commit with $base"
# Committed since the fork, changed in the working tree and new files not yet added
changed="$( { git diff --name-only --no-renames "$fork" -- ios; git ls-files --others --exclude-standard -- ios; } |
  sort -u)"

# Top-level declarations of a Swift file, one "kind name" per line: "struct Capture", "extension String",
# "func formatMinor". Attributes and modifiers before the keyword are skipped
declarations() {
  awk '
    /^[A-Za-z@]/ {
      line = $0
      if (match(line, /(^|[ ])(struct|class|enum|actor|protocol|extension|func)[ ]+[A-Za-z_][A-Za-z0-9_]*/)) {
        decl = substr(line, RSTART, RLENGTH)
        sub(/^ /, "", decl)
        split(decl, part, /[ ]+/)
        print part[1] " " part[2]
      }
    }' "$1"
}

# The suites of a test file: the top-level types and extensions holding an @Test, and XCTestCase classes
suites_of() {
  awk '
    /^[A-Za-z@]/ {
      if (match($0, /(^|[ ])(struct|class|enum|actor|extension)[ ]+[A-Za-z_][A-Za-z0-9_]*/)) {
        decl = substr($0, RSTART, RLENGTH)
        sub(/^ /, "", decl)
        split(decl, part, /[ ]+/)
        current = part[2]
        if ($0 ~ /XCTestCase/) suite[current] = 1
      }
    }
    /@Test/ && current != "" { suite[current] = 1 }
    END { for (name in suite) print name }' "$1"
}

is_test_file() {
  grep -Eq '@Test|XCTestCase' "$1"
}

[ -n "$changed" ] || everything "nothing in ios/ changed since $base"

work="$(mktemp -d "${TMPDIR:-/tmp}/kapelka-affected.XXXXXX")"
trap 'rm -rf "$work"' EXIT
: > "$work/names"
: > "$work/suites"

app_types="$(find ios/Kapelka -name '*.swift' -print0 | xargs -0 cat | awk '
  /^[A-Za-z@]/ && match($0, /(^|[ ])(struct|class|enum|actor|protocol)[ ]+[A-Za-z_][A-Za-z0-9_]*/) {
    decl = substr($0, RSTART, RLENGTH); sub(/^ /, "", decl); split(decl, part, /[ ]+/); print part[2]
  }' | sort -u)"

files=0
while IFS= read -r file; do
  case "$file" in
    *.md) continue ;;
    ios/Kapelka/*.swift | ios/KapelkaTests/*.swift) ;;
    *) everything "$file is not a Swift file of Kapelka/ or KapelkaTests/" ;;
  esac
  [ -f "$file" ] || everything "$file is gone"
  files=$((files + 1))
  if [ "${file#ios/KapelkaTests/}" != "$file" ] && is_test_file "$file"; then
    suites_of "$file" >> "$work/suites"
  fi
  declarations "$file" | while read -r kind name; do
    if [ "$kind" != extension ] || printf '%s\n' "$app_types" | grep -qx "$name"; then
      printf '%s\n' "$name"
    fi
  done >> "$work/names"
done <<< "$changed"

[ "$files" -gt 0 ] || everything "only Markdown changed in ios/"

sort -u -o "$work/names" "$work/names"
if [ -s "$work/names" ]; then
  while IFS= read -r test_file; do
    if is_test_file "$test_file" && grep -qwF -f "$work/names" "$test_file"; then
      suites_of "$test_file" >> "$work/suites"
    fi
  done < <(find ios/KapelkaTests -name '*.swift' | sort)
fi

sort -u -o "$work/suites" "$work/suites"
[ -s "$work/suites" ] || everything "no test names what changed"

echo "affected-tests.sh: $(wc -l < "$work/suites" | tr -d ' ') suites for $files changed Swift files since $base." >&2
sed 's|^|-only-testing:KapelkaTests/|' "$work/suites"
