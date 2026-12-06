# «Пастель»: краткая справка для агента

> Перенесено из `CLAUDE.md` 2026-12-06, чтобы корневые инструкции агента грузились короче. Текст — как был там.

## Design System (WebApp Frontend) — «Пастель»

**IMPORTANT: All frontend work follows the design system «Пастель» (milestone 10).** Rules: [`docs/pastel/design-system.md`](../../docs/pastel/design-system.md); one spec per component: [`docs/pastel/components/`](../../docs/pastel/components/); screens: the canvas linked from [`docs/pastel/README.md`](../../docs/pastel/README.md). The older guides in `docs/knowledge-base/10-design-guidelines/` are archived.

### Quick Reference (MUST FOLLOW)

| Aspect | Rule |
|--------|------|
| **Font** | Manrope 500–800, self-hosted (`@fontsource-variable/manrope`, `fonts.css`). The design system names Google Fonts — we self-host on purpose; `npm run check:fonts` fails on any font CDN |
| **Colour** | Neutral base, one contrast accent (`primary`), pastel only as backgrounds of category tiles/dots and month tiles, text on pastel always `pastel-ink`. Income green with «+», expenses `ink` with «−». No gradients, no card shadows, no emoji |
| **Themes** | Light and dark from the same tokens. Theme: «как в Telegram» (`colorScheme`), light or dark (`ThemeController`, `useTheme`) |
| **Numbers** | Integer minor units in code; shown with sign, unit and non-breaking groups via `formatMinor()`; tabular figures everywhere |
| **Shape** | Everything pressable is a pill or circle; cards `rounded-card` (24px), balance card and sheets `rounded-hero` (28px) |
| **Touch** | At least 44px (`size-touch`); main button and quick input 56px (`h-button`) |
| **Popups** | Only the bottom `Sheet`; deleting has no confirm dialog — a toast with «Отменить» (`showUndoToast` with a real undo) |
| **Copy** | Russian, short, verbs on buttons; labels must survive +30% (Uzbek) |

### Where things are

- **Tokens:** `docs/pastel/tokens.json` → `npm run tokens:pastel` → `webapp/src/app/styles/pastel-tokens.css` and `webapp/src/shared/config/pastelTokens.ts` (generated, never edit; `npm run check:tokens` is part of verify).
- **Tailwind names:** Pastel colours `bg-bg`, `text-ink`, `text-ink-muted`, `bg-track`, `bg-sheet`, `bg-sheet-card`, `border-line`, `bg-pastel-mint`…; radii `rounded-tile|control|card|hero|pill`; sizes `h-touch|key|control|button|row`; text styles `type-balance`, `type-section`, `type-label`, `type-body`, `type-body-strong`, `type-button`…; the accent `bg-primary`, the card `bg-card`, income `text-income`. There are no shadcn names (`bg-background`, `text-muted-foreground`…) since #290.
- **Components:** `webapp/src/shared/ui/pastel/` — `Button`, `Segmented`, `SwitchRow`, `ChoiceChips`, `SettingsSection`/`SettingsRow`, `CategoryDot`, `CategoryTile`, `ProblemScreen`, `SkeletonBlock`, `Keypad`, `UndoToast`, `Sheet`, `CategoryPicker`, `AccountPicker`, `CalendarSheet`, `OfflineBar`, `PageShell` (the page column), `LoadingScreen` (a screen other than Home while its code loads or the user and the settings are read: the theme's background and the sign, no spinner — #290). Every screen uses these. Outside `pastel/`, `shared/ui` keeps only the error boundary and the primitives that the limit and subscription widgets held for #319 use; they go with that decision.
- **Logic helpers:** `shared/lib/money` (format, keypad), `shared/lib/undo` (toast stack), `shared/lib/dates` (local dates, calendar), `shared/lib/theme`, `shared/lib/pastel` (category colours), `shared/lib/offline` (connection state, Dexie outbox, reads kept for the offline mode — FT-129).
- **Showcase:** `/dev/pastel` renders the components side by side in light and dark (sheets and toasts open in the page theme — switch the system theme to see the other), with a +30% label switch. It ships in builds and opens without a session, so it can be checked inside the Mini App too, but is not linked. Check new components there before using them on screens.
- **Acceptance:** a screen is compared by screenshot with its canvas board (task field `Design`), light and dark, at 390px.
