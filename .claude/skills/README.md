# Скиллы Claude в репозитории

Папки здесь — скиллы Claude Code для всех сессий в этом репозитории. Дизайн-скиллы поставлены 2026-12-12 (#962) по просьбе Шукура; это сторонний текст, скопированный без скриптов, хуков и обращения к сети.

| Скилл | Откуда | Лицензия | Что взято | Для чего |
|---|---|---|---|---|
| `impeccable` | [pbakaus/impeccable](https://github.com/pbakaus/impeccable) @ 66b4191 | Apache-2.0 | SKILL.md, справочники audit/critique/polish/layout/… и `ios.md` | аудит и критика экрана, iOS и Mini App |
| `ui-ux-pro-max` | [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) @ 24355cf | MIT | только `references/` (правила по приоритетам, чек-лист перед сдачей); SKILL.md сокращён | чек-лист экрана |
| `web-design-guidelines` | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) @ 18e8440 | MIT | как есть | Mini App, вывод `file:line` |
| `better-ui` | [jakubkrehel/skills](https://github.com/jakubkrehel/skills) @ db4bc36 | MIT | как есть | полировка поверхностей и иконок |

**Не поставлен:** `taste-skill` ([Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill)) — он для сайтов-лендингов (фото, шейдеры, «одна секция на экран»), весит 36 МБ ассетов и добавляет Stop-хук, который запускает `node`.

**Главное правило:** «Пастель» (`docs/pastel/`), CLAUDE.md и решения Шукура (`docs/tasks/decisions.md`) важнее любого совета скилла. Тени карточек, второй акцент, градиенты, эмодзи, свои шрифты и палитры из скиллов не предлагать.

Обновлять — только по просьбе Шукура: скопировать новую версию текста, перечитать изменения целиком, поправить коммит в этой таблице и заметку «Kapelka» в SKILL.md.
