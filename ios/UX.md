# Kapelka для iPhone: как должно ощущаться

Правила интерфейса iOS-приложения (решение 2026-12-04, `docs/tasks/decisions.md`). Шукур: «максимально удобно,
максимально нативно, чётко и без лагов». Цвета, шрифт и тексты — «Пастель» (`docs/pastel/`, токены —
`Kapelka/UI/HomePalette.swift`); доски холста Mini App — образец **содержания** экрана, а не пикселей.

Основа — разбор Apple HIG и лучших iOS-трекеров (Copilot Money, Apple Card, Monefy, Cashew, Goodbudget и др.) от
2026-12-04; ссылки — в конце.

## Скорость действий

- **Записать трату — одно касание с любого экрана.** Поле «Записать…» с микрофоном — аксессуар панели вкладок
  (`.tabViewBottomAccessory`), как мини-плеер в Music; вкладкой действие не делаем (HIG: вкладки — только навигация).
  Action Button и Siri ведут туда же.
- **Частые траты — чипами:** касание пишет сразу, с «Отменить» («Вернуть» — только у удалённого).
- **Исправить запись — 1–2 касания.** Свайп справа — «Удалить» (полный свайп, «Вернуть»); свайп слева — «Категория»;
  долгое нажатие — контекстное меню с теми же действиями («Изменить», «Категория», «Повторить», «Удалить» последним,
  красным). Всё, что есть в меню, есть и в обычном интерфейсе.
- **Авторазбор проверяется сразу:** новые оплаты и записи с «?» — в «Проверить» на главной, «Ок» свайпом.
- **Сохранение мгновенное:** сначала копия на телефоне и экран, сеть потом, без спиннеров на сохранении.

## Нативно

- Системные компоненты, окрашенные «Пастелью»: `NavigationStack`, `List`, `.sheet` с
  `presentationDetents([.medium, .large])` и видимой ручкой, `.swipeActions`, `.contextMenu`, `.searchable` с
  токенами-фильтрами, `.refreshable`, `Menu`, `DatePicker`, Swift Charts. Своих жестов и самодельных листов не
  делаем.
- Лист правки: «Отмена» слева, «Готово» справа; при несохранённых правках закрытие свайпом спрашивает. Лист из листа
  не открываем — выбор внутри того же листа.
- Liquid Glass панели вкладок и тулбаров не перекрываем своими фонами.
- Хаптика по смыслу и редко: success — записал, error — не прошло, selection — сменил значение.
- Анимации — системные (`.smooth`, `.snappy`), только на изменение данных.
- Dynamic Type, тёмная тема, VoiceOver, Reduce Motion — всегда; цвет не единственный носитель смысла.

## Обзор (бывшая «Аналитика»)

Один экран — один вопрос: «куда ушли деньги» (#814). Как у Apple Card: неделя / месяц / год, свайп по итогу к прошлым
периодам, шкала столбиков — по данным показанного периода (прошлый не рисуется; общая шкала с ним оставляла пустой
график тихой недели — аудит 2026-12-06); главный вывод — текстом в заголовке; выбор значения пальцем по всей области
графика.

- Сверху **один ряд управления**: пилюля периода «‹ Декабрь 2026 ›» (стрелки 44 pt шагают период, на краю истории
  гаснут; нажатие на название — меню Неделя / Месяц / Год) и переключатель Расходы / Доходы. Не влезает в ширину
  (длинная неделя, крупный шрифт) — переключатель уходит вторым рядом (`ViewThatFits`).
- Порядок: итог → «По категориям» (первые 3 строки и «Все N категорий», кольца нет — строки говорят то же) → график
  по дням.
- Внизу «Дальше»: прогноз остатка месяца, цели, строки «Регулярные платежи» и «Спросить Kapelka» (круг 40 pt,
  название, подпись, шеврон). В шапке — только настройки.
- Прогноз и цели — те же модели, что у главной (`TabModels` в `RootView`, по одному экземпляру на приложение).

## Без лагов

На телефоне вся история — тысячи записей и дальше десятки тысяч; экран не должен замедляться с ней.

- В `body` — ничего тяжёлого: форматтеры статические, суммы, группировки и строки готовятся в модели.
- Чтение копии, фильтр, поиск, группировка по дням, сводки — вне main; на экран — готовый результат.
- Пересчёт — только когда данные изменились, и один раз на изменение; многостраничный синк будит экраны один раз.
- Поиск — с задержкой ~200 мс, ключ поиска считается один раз на запись.
- Строки получают готовые значения, а не весь store; id — из базы, стабильные; без `AnyView` в строках.
- Открыть вкладку или лист — мгновенно, данные из копии, сеть — в фоне.
- Задача, которая трогает «Записи», главную или синк, проверяет время на наборе из 30 000 записей.

## Источники

- HIG: [Lists and tables](https://developer.apple.com/design/human-interface-guidelines/lists-and-tables),
  [Sheets](https://developer.apple.com/design/human-interface-guidelines/sheets),
  [Context menus](https://developer.apple.com/design/human-interface-guidelines/context-menus),
  [Search fields](https://developer.apple.com/design/human-interface-guidelines/search-fields),
  [Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars),
  [Playing haptics](https://developer.apple.com/design/human-interface-guidelines/playing-haptics),
  [Charts](https://developer.apple.com/design/human-interface-guidelines/charts)
- Производительность: [WWDC25 «Optimize SwiftUI performance with Instruments»](https://developer.apple.com/videos/play/wwdc2025/306/),
  [WWDC23 «Demystify SwiftUI performance»](https://developer.apple.com/videos/play/wwdc2023/10160/),
  [Understanding and improving SwiftUI performance](https://developer.apple.com/documentation/xcode/understanding-and-improving-swiftui-performance)
- Приложения: [Copilot Money](https://help.copilot.money/en/articles/11157550-quick-start-guide),
  [Apple Card](https://support.apple.com/102329), [Monefy](https://screensdesign.com/showcase/monefy-money-tracker),
  [Cashew](https://cashewapp.web.app/faq.html),
  [Monzo — быстрый выбор категории](https://community.monzo.com/t/quick-category-selection/28762)
