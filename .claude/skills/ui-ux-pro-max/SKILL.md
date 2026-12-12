---
name: ui-ux-pro-max
description: "UI/UX rules by priority (accessibility, touch, performance, layout, typography, color, animation, forms, navigation, charts) and a pre-delivery checklist for app UI. Use when reviewing or fixing interfaces in the iOS app or the Mini App."
---

# UI/UX Pro Max — правила (локальная копия)

> **Kapelka.** Из nextlevelbuilder/ui-ux-pro-max-skill @ 24355cf, MIT (`LICENSE`). Взяты только справочники правил из `references/`. Поисковый инструмент (`scripts/search.py`), CSV-базы стилей, палитр и шрифтов, генерация дизайн-системы не установлены: у Kapelka своя дизайн-система «Пастель» (`docs/pastel/`), она и решения Шукура важнее советов отсюда. Палитры, шрифты и стили из апстрима не предлагать.

## When to Apply

Use this Skill when the task involves **UI structure, visual design decisions, interaction patterns, or user experience quality control**: designing new pages, creating/refactoring UI components, choosing color/typography/spacing/layout systems, reviewing UI for UX/accessibility/consistency, implementing navigation/animation/responsive behavior, or improving perceived quality and usability.

Skip it for pure backend logic, API/database design, non-visual performance work, infrastructure/DevOps, or non-visual scripts — unless the task changes how something **looks, feels, moves, or is interacted with**.

## Rule Categories by Priority

*Follow priority 1→10 to decide which category to focus on first; The full rule text for every category lives in `references/quick-reference.md` — read it on demand rather than loading it every time.*

| Priority | Category | Impact | Domain | Key Checks (Must Have) | Anti-Patterns (Avoid) |
|----------|----------|--------|--------|------------------------|------------------------|
| 1 | Accessibility | CRITICAL | `ux` | Contrast 4.5:1, Alt text, Keyboard nav, Aria-labels | Removing focus rings, Icon-only buttons without labels |
| 2 | Touch & Interaction | CRITICAL | `ux` | Min size 44×44px, 8px+ spacing, Loading feedback | Reliance on hover only, Instant state changes (0ms) |
| 3 | Performance | HIGH | `ux` | WebP/AVIF, Lazy loading, Reserve space (CLS &lt; 0.1) | Layout thrashing, Cumulative Layout Shift |
| 4 | Style Selection | HIGH | `style`, `product` | Match product type, Consistency, SVG icons (no emoji) | Mixing flat & skeuomorphic randomly, Emoji as icons |
| 5 | Layout & Responsive | HIGH | `ux` | Mobile-first breakpoints, Viewport meta, No horizontal scroll | Horizontal scroll, Fixed px container widths, Disable zoom |
| 6 | Typography & Color | MEDIUM | `typography`, `color` | Base 16px, Line-height 1.5, Semantic color tokens | Text &lt; 12px body, Gray-on-gray, Raw hex in components |
| 7 | Animation | MEDIUM | `ux`, `gsap` | Context-aware timing, Motion conveys meaning, Spatial continuity | One duration for every transition, Animating width/height, No reduced-motion |
| 8 | Forms & Feedback | MEDIUM | `ux` | Visible labels, Error near field, Helper text, Progressive disclosure | Placeholder-only label, Errors only at top, Overwhelm upfront |
| 9 | Navigation Patterns | HIGH | `ux` | Predictable back, Bottom nav ≤5, Deep linking | Overloaded nav, Broken back behavior, No deep links |
| 10 | Charts & Data | LOW | `chart` | Legends, Tooltips, Accessible colors | Relying on color alone to convey meaning |

For the full rule list per category (all 141 UX guidelines with rationale), read `references/quick-reference.md`. For app-specific polish rules (icons, touch feedback, dark mode contrast, safe areas) and the canonical pre-delivery checklist, read `references/pro-rules.md`.


## Как пользоваться в Kapelka

1. Аудит или правка экрана: пройти таблицу выше сверху вниз, полный текст правил — `references/quick-reference.md` (§1–§3 обязательно).
2. Перед сдачей экрана iOS или Mini App — «Pre-Delivery Checklist» из `references/pro-rules.md`: светлая и тёмная, крупный шрифт (Dynamic Type), Reduce Motion, 390px.
3. Находка, которая спорит с «Пастелью» (например, тени карточек или второй акцент), — не находка: так решено в `docs/pastel/design-system.md`.
