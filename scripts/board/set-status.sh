#!/usr/bin/env bash
# Двигает карточку issue на доске Kapelka (Project 1 chollak) в колонку Status.
# Вызывает .github/workflows/board.yml; токен с доступом к доске — в GH_TOKEN (секрет PROJECT_TOKEN).
# Использование: set-status.sh <номер issue> <Очередь|В работе|Проверка|Backlog|Готово>
# Карточку не создаёт: на доску попадают только issues с меткой board (Auto-add). «Готово» — только закрытой issue,
# остальные колонки — только открытой (#988). Публичный журнал: только номер и колонка.
set -euo pipefail

REPO_OWNER="${REPO_OWNER:-chollak}"
REPO_NAME="${REPO_NAME:-finance-tracker-backend}"
PROJECT_ID="PVT_kwHOAbnyHM4BNlOY"
STATUS_FIELD="PVTSSF_lAHOAbnyHM4BNlOYzg8iMnw"

number="${1:?номер issue}"
status="${2:?колонка}"

case "$status" in
  Backlog) option=f75ad846 ;;
  Очередь) option=5029825f ;;
  "В работе") option=47fc9ee4 ;;
  Проверка) option=eac6ee8d ;;
  Готово) option=$(bash "$(dirname "$0")/done-option.sh") ;;
  *) echo "Неизвестная колонка: $status" >&2; exit 2 ;;
esac

[[ "$number" =~ ^[0-9]+$ ]] || { echo "Номер issue — только цифры" >&2; exit 2; }

read -r state item current < <(gh api graphql \
  -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){issue(number:$n){state projectItems(first:20){nodes{id project{id} fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{optionId}}}}}}}' \
  -f o="$REPO_OWNER" -f r="$REPO_NAME" -F n="$number" \
  --jq ".data.repository.issue | [.state, ((.projectItems.nodes[] | select(.project.id == \"$PROJECT_ID\") | .id) // \"-\"), ((.projectItems.nodes[] | select(.project.id == \"$PROJECT_ID\") | .fieldValueByName.optionId) // \"-\")] | @tsv" \
  2>/dev/null || echo "- - -")

if [ "$state" = "-" ] || [ -z "$state" ]; then echo "#$number: не issue или нет доступа — пропуск"; exit 0; fi
if [ "$status" = "Готово" ] && [ "$state" = "OPEN" ]; then echo "#$number: открыта — «Готово» только закрытой, пропуск"; exit 0; fi
if [ "$status" != "Готово" ] && [ "$state" != "OPEN" ]; then echo "#$number: закрыта — пропуск"; exit 0; fi
if [ "$item" = "-" ]; then echo "#$number: не на доске — пропуск"; exit 0; fi
if [ "$current" = "$option" ]; then echo "#$number: уже «$status»"; exit 0; fi

gh api graphql \
  -f query='mutation($p:ID!,$i:ID!,$f:ID!,$o:String!){updateProjectV2ItemFieldValue(input:{projectId:$p,itemId:$i,fieldId:$f,value:{singleSelectOptionId:$o}}){projectV2Item{id}}}' \
  -f p="$PROJECT_ID" -f i="$item" -f f="$STATUS_FIELD" -f o="$option" >/dev/null
echo "#$number → «$status»"
