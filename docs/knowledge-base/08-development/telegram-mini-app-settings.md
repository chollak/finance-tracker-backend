# Mini App в Telegram: экран загрузки, «На экран Домой», «Настройки»

Что Mini App берёт из Telegram сам и что настраивается руками в BotFather (#836, Bot API 7.0–8.0).

## В коде (ничего настраивать не нужно)

- **«Настройки» в меню Mini App** (`SettingsButton`, Bot API 7.0) открывает «Ещё» — `AppShell`, `showSettingsButton`
  (`webapp/src/shared/lib/telegram/homeScreen.ts`).
- **Иконка на экране Домой** (`addToHomeScreen`, `checkHomeScreenStatus`, Bot API 8.0):
  - на главной — тихая строка «Kapelka на экран Домой», один раз: когда у человека уже 3 записи, а Telegram говорит, что
    иконки нет (`missed`) или не знает (`unknown`); нажатие или «Не сейчас» закрывают её навсегда на этом устройстве
    (`localStorage` `kapelka-home-screen-offer-closed`);
  - в «Ещё» → «Вид» — строка «На экран Домой», пока иконки нет;
  - вне Telegram, в старом клиенте и там, где иконок нет (`unsupported`), — ничего не показывается.

## Экран загрузки — руками в BotFather

Пока Mini App грузится, Telegram показывает свой экран: иконку и фон. Без настройки — пустой белый экран, в тёмной
теме тоже. Настраивается один раз:

1. BotFather → `/mybots` → бот Kapelka → **Bot Settings** → **Configure Mini App** → **Loading Screen**
   (в некоторых версиях BotFather — через Mini App в самом BotFather: **Open** → бот → **Mini App** → **Loading screen**).
2. **Icon** — `webapp/public/icons/icon.svg` (знак Kapelka, сплошной силуэт).
3. **Цвета** — из токенов «Пастели» (`docs/pastel/tokens.json`), такие же, как фон экрана, чтобы загрузка без вспышки
   переходила в приложение:

| | Фон (background) | Шапка (header) |
|---|---|---|
| Светлая | `#f3f3f5` (`bg`) | `#f3f3f5` |
| Тёмная | `#111214` (`bg`) | `#111214` |

Проверка: закрыть Mini App, открыть заново на телефоне — на загрузке знак Kapelka на фоне экрана, в светлой и тёмной
теме Telegram.
