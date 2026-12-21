#!/usr/bin/env bash
# Проход по доске Kapelka: закрытая issue не в «Готово» → «Готово» (#988).
# Встроенный workflow доски «Pull request linked → В работе» двигает и закрытые issues (PR с Closes #N, открытый
# после закрытия), а при мерже гоняется с «Item closed → Готово» — так закрытые карточки застревали в «В работе».
# Токен с доступом к доске — в GH_TOKEN. Публичный журнал: только номера и счётчик.
set -euo pipefail

PROJECT_ID="PVT_kwHOAbnyHM4BNlOY"
STATUS_FIELD="PVTSSF_lAHOAbnyHM4BNlOYzg8iMnw"
done_option=$(bash "$(dirname "$0")/done-option.sh")

# Строки: id карточки, номер issue, optionId колонки (или -), только закрытые issues
stuck=$(gh api graphql --paginate \
  -f query='query($p:ID!,$endCursor:String){node(id:$p){... on ProjectV2{items(first:100,after:$endCursor){pageInfo{hasNextPage endCursor} nodes{id fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{optionId}} content{... on Issue{number state}}}}}}}' \
  -f p="$PROJECT_ID" \
  --jq ".data.node.items.nodes[] | select(.content.state == \"CLOSED\") | select((.fieldValueByName.optionId // \"-\") != \"$done_option\") | [.id, .content.number] | @tsv")

moved=0
while IFS=$'\t' read -r item number; do
  [ -n "$item" ] || continue
  gh api graphql \
    -f query='mutation($p:ID!,$i:ID!,$f:ID!,$o:String!){updateProjectV2ItemFieldValue(input:{projectId:$p,itemId:$i,fieldId:$f,value:{singleSelectOptionId:$o}}){projectV2Item{id}}}' \
    -f p="$PROJECT_ID" -f i="$item" -f f="$STATUS_FIELD" -f o="$done_option" >/dev/null
  echo "#$number → «Готово»"
  moved=$((moved + 1))
done <<< "$stuck"
echo "Закрытых не в «Готово» поправлено: $moved"

# Открытые карточки по колонкам — для сверки доски из облака (только номера)
gh api graphql --paginate \
  -f query='query($p:ID!,$endCursor:String){node(id:$p){... on ProjectV2{items(first:100,after:$endCursor){pageInfo{hasNextPage endCursor} nodes{fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}} content{... on Issue{number state}}}}}}}' \
  -f p="$PROJECT_ID" \
  --jq '.data.node.items.nodes[] | select(.content.state == "OPEN") | "\(.fieldValueByName.name // "без колонки")\t#\(.content.number)"' \
  | sort | awk -F'\t' '{a[$1] = a[$1] " " $2} END {for (k in a) print "Открыты в «" k "»:" a[k]}'

