#!/usr/bin/env bash
# Opens or updates the board issue for a server problem (#453), from GitHub Actions: deploy.yml after a failed deploy,
# health.yml after a failed check. Issues carry the labels `board` and `сервер`; one open issue per kind (KIND), later
# failures of the same kind add a comment instead of a new issue. The body holds statuses and counters only.
#
#   GH_TOKEN=… GITHUB_REPOSITORY=owner/repo ops/server/report-issue.sh <kind> <title> <body-file>
set -euo pipefail

kind="$1"
title="$2"
body_file="$3"
repo="${GITHUB_REPOSITORY:?}"
marker="<!-- kapelka-server:$kind -->"
run_url="${GITHUB_SERVER_URL:-https://github.com}/$repo/actions/runs/${GITHUB_RUN_ID:-0}"

body="$(cat "$body_file")

Запуск: $run_url

_Открыто автоматически workflow сервера ($kind), см. docs/knowledge-base/08-development/server.md._
$marker"

# The label may not exist yet; 422 means it does
gh api "repos/$repo/labels" -f name="сервер" -f color="b60205" \
  -f description="Тревоги и сбои облачного сервера (#453)" >/dev/null 2>&1 || true

# The label goes as a parameter, so gh encodes it: written raw into the path, the Cyrillic broke the request (HTML 400)
existing="$(gh api -X GET "repos/$repo/issues" -f state=open -f labels=сервер -f per_page=100 \
  --jq ".[] | select(.body != null and (.body | contains(\"$marker\"))) | .number" | head -n 1)"

if [ -n "$existing" ]; then
  gh api "repos/$repo/issues/$existing/comments" -f body="$body" >/dev/null
  echo "updated issue #$existing"
else
  number="$(gh api "repos/$repo/issues" -f title="$title" -f body="$body" -f "labels[]=board" -f "labels[]=сервер" \
    --jq .number)"
  echo "opened issue #$number"
fi
