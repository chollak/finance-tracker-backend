> Архив, не сверяется с кодом (перенесено 2026-12-07, #326). Действующее — доска Kapelka, `CLAUDE.md`, `docs/knowledge-base/`, `docs/pastel/`.

# Design System Summary

Status: archived (#290). The design system is «Пастель»: rules in [`docs/pastel/design-system.md`](pastel/design-system.md), components in `webapp/src/shared/ui/pastel/`. The shadcn primitives, `PageHeader`, `FormPageHeader` and the Onest font described below are gone; this page is kept as history.

The project previously had an experimental `webapp/src/design-system/` folder. That package was removed. The current design system is implemented through shared shadcn/Radix-style primitives in `webapp/src/shared/ui/` plus CSS tokens in `webapp/src/app/styles/globals.css`.

## Current architecture

```text
webapp/src/shared/ui/
├── button.tsx
├── badge.tsx
├── card.tsx
├── page-header.tsx
├── form-page-header.tsx
├── typography.tsx      # PageShell, SectionStack, AmountText, MetricStat
└── ...                 # dialogs, sheets, forms, tabs, inputs
```

## Core decisions

- Font: **Onest**, loaded globally with weights 400–800.
- Layout: mobile-first Telegram Mini App.
- Standard card radius: `rounded-2xl` / 24px.
- Larger radius: `rounded-3xl` only for deliberate feature cards/modals.
- Every screen renders inside the app shell (`app/router/AppShell.tsx`, owns `<main>`) as `PageShell` + `PageHeader` / `FormPageHeader`.
- No bottom bar (FT-110): Home opens History and Analytics, «Ещё» the rest; nested screens get «Назад» (Telegram's BackButton inside Telegram).

## Color rules

Use design tokens, not raw palette classes.

Semantic tokens:

| Token | Meaning |
|---|---|
| `income` | income / positive money movement |
| `expense` | expenses / negative money movement |
| `warning` | limits, trial/premium notices, near-limit states |
| `success` | successful/healthy states |
| `destructive` | dangerous destructive actions, overdue danger |

Generic CTAs use `primary`/`secondary`/`muted`, not money colors.

## Key shared primitives

| Primitive | Purpose |
|---|---|
| `PageShell` | consistent page width/padding; `as="main"` for standalone routes |
| `SectionStack` | consistent vertical rhythm |
| `PageHeader` | core tab page titles |
| `FormPageHeader` | add/edit/detail page back button + title |
| `AmountText` | tabular money display with small `UZS` suffix |
| `MetricStat` | small finance stat cards |
| `Card` | standard content container |
| `Dock` | mobile bottom navigation |

## Verification

For every UI slice:

```bash
npm run build:webapp
npm run verify
```

For visual QA:

```bash
TELEGRAM_USER_ID=<test Telegram id> BASE_URL=http://127.0.0.1:3000 VIEWPORT_WIDTH=390 VIEWPORT_HEIGHT=844 OUT_DIR=/tmp/ui-audit ROUTES=/,/transactions,/analytics,/more npm run design:audit
```

Check screenshots visually; build/console checks are not enough for design QA.
