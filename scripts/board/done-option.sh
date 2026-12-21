#!/usr/bin/env bash
# Печатает id варианта «Готово» поля Status доски Kapelka: ищет по имени, чтобы не зависеть от id (#988).
set -euo pipefail
STATUS_FIELD="PVTSSF_lAHOAbnyHM4BNlOYzg8iMnw"
option=$(gh api graphql \
  -f query='query($f:ID!){node(id:$f){... on ProjectV2SingleSelectField{options{id name}}}}' \
  -f f="$STATUS_FIELD" --jq '.data.node.options[] | select(.name == "Готово") | .id')
[ -n "$option" ] || { echo "На доске нет колонки «Готово»" >&2; exit 1; }
printf '%s\n' "$option"
