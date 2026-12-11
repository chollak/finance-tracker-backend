# N1: главная не обновляется после записи — отладка (2026-12-11)

## Итог

- **Это не регрессия сегодняшних мержей.** На `6fe790f6` (последний коммит main до 2026-12-11, до #921) главная замирает так же, как на `a795d20f` (main сейчас). Ожидание `await remind(...)` в `HomeModel.readOnce()` появилось в `71c9367a` (#728, 2026-12-07).
- **Причина.** `HomeModel.readOnce()` после показа сводки ждёт `await remind(...)` → `SystemRegularReminders.replace(with:)`. Это вызовы `UNUserNotificationCenter` (`pendingNotificationRequests`, `add`). Пока висит системный запрос «Kapelka запрашивает разрешение на уведомления» и на него не ответили, этот `await` не возвращается.
  - Задача `reading` остаётся незавершённой, поэтому каждый следующий `reload()` попадает в `if let reading { return await reading.value }` и ждёт её.
  - `watch()` висит внутри первого `reload()` и до `for await … copy.changes()` не доходит. Хранилище будит наблюдателей (`wake watchers=2`), но главная их не слушает.
- **Когда на запрос ответили** («Разрешить»), всё работает: на каждую запись приходят `watch tick` → `readOnce` → новые суммы. Смена вкладки тоже перечитывает данные.
- **Кого задевает.** На телефоне, где уведомления уже разрешены или запрещены, этого нет. Главная замирает у нового пользователя, пока системный запрос не закрыт. В моих прогонах запрос стоял неотвеченным, потому что XCUITest не трогает окна SpringBoard. Отсюда N1 и находка 3 в обоих прогонах.

## Сценарий

`хлеб 8000` → закрыть «Записать» → 10 с → «Записи» → «Главная»; затем то же с `сыр 20000`. Новая пустая база на `:3100`, симулятор стёрт перед каждой сборкой.

| Сборка | Запрос уведомлений | Главная после записи |
|--------|-------------------|----------------------|
| `a795d20f` (main) | не отвечен | не меняется (−28 000 → −28 000 после двух записей) |
| `a795d20f` (main) | «Разрешить» | −56 000 → −64 000 → −84 000, обновляется сразу |
| `6fe790f6` (до #921) | не отвечен | не меняется (−112 000 после двух записей) |
| `6fe790f6` (до #921) | ответ был до прогона (симулятор не стёрся) | −84 000 → −92 000 → −112 000, обновляется |

Во всех случаях «Записи» показывают новую запись сразу.

## Временные логи (откачены, в коммит не вошли)

- `os_log` в `HomeModel.watch()`: старт, каждая итерация, выход.
- В `readOnce()`: перед `guard source != counted` и после чтения, вокруг `remind`.
- В `LocalStore.changed()/wake()/settle()` и в применение страницы синхронизации.

### main, запрос не отвечен — зависание на `remind start`

```
13:08:13.509sync-client] Sync since 19: HTTP 200
13:08:13.519ftdbg-store] FTDBG store page news=false hasMore=false cursor=19
13:08:13.519ftdbg-store] FTDBG store settle unannounced=false rev=0
13:08:13.519ftdbg-store] FTDBG store settle unannounced=false rev=0
13:08:14.114home] FTDBG watch start
13:08:14.461home] FTDBG readOnce rev=0 ops=0 ready=0 queued=0 cursor=nil metaCursor=19 same=false
13:08:14.648home] FTDBG readOnce read records=2 moves=0 accounts=1
13:08:14.651home] FTDBG remind start
13:08:32.703capture-client] Capture C7E3CF4A-9994-47AA-BC6F-6ED357145D05: HTTP 200
13:08:32.707ftdbg-store] FTDBG store changed rev=1 watchers=2
13:08:32.707ftdbg-store] FTDBG store wake watchers=2 rev=1
13:08:52.062sync-client] Sync since 19: HTTP 200
13:08:52.071ftdbg-store] FTDBG store page news=true hasMore=false cursor=20
13:08:52.071ftdbg-store] FTDBG store settle unannounced=true rev=2
13:08:52.071ftdbg-store] FTDBG store wake watchers=2 rev=2
13:08:52.071ftdbg-store] FTDBG store settle unannounced=false rev=2
13:08:57.736home] FTDBG watch start
13:09:10.980capture-client] Capture 20BA1263-7CFD-45AB-8E6D-93249EA25A68: HTTP 200
13:09:10.987ftdbg-store] FTDBG store changed rev=3 watchers=2
13:09:10.987ftdbg-store] FTDBG store wake watchers=2 rev=3
13:09:30.308sync-client] Sync since 20: HTTP 200
13:09:30.308ftdbg-store] FTDBG store page news=true hasMore=false cursor=21
13:09:30.308ftdbg-store] FTDBG store settle unannounced=true rev=4
13:09:30.309ftdbg-store] FTDBG store wake watchers=2 rev=4
13:09:30.309ftdbg-store] FTDBG store settle unannounced=false rev=4
13:09:35.988home] FTDBG watch start
```

После `remind start` в 13:08:14 нет `remind end`. Дальше `store wake watchers=2` срабатывает на каждую запись и синхронизацию, но `watch tick` нет ни одного. При возврате на «Главную» новый `watch start` ничего не читает: он ждёт ту же зависшую задачу `reading`.

### main, после «Разрешить» — всё работает

```
13:10:40.656home] FTDBG watch start
13:10:41.091home] FTDBG readOnce rev=0 ops=0 ready=0 queued=0 cursor=nil metaCursor=21 same=false
13:10:41.348home] FTDBG readOnce read records=4 moves=0 accounts=1
13:10:41.352home] FTDBG remind start
13:10:57.035home] FTDBG remind end
13:11:00.181home] FTDBG readOnce rev=0 ops=0 ready=0 queued=1 cursor=nil metaCursor=21 same=false
13:11:00.189home] FTDBG readOnce read records=4 moves=0 accounts=1
13:11:00.191home] FTDBG remind start
13:11:00.191home] FTDBG remind end
13:11:02.376home] FTDBG watch tick
13:11:02.422home] FTDBG readOnce rev=1 ops=0 ready=0 queued=0 cursor=nil metaCursor=21 same=false
13:11:02.436home] FTDBG readOnce read records=5 moves=0 accounts=1
13:11:02.444home] FTDBG remind start
13:11:02.444home] FTDBG remind end
13:11:02.458home] FTDBG readOnce rev=1 ops=0 ready=0 queued=0 cursor=nil metaCursor=21 same=true
13:11:21.489home] FTDBG watch end cancelled=true
13:11:27.290home] FTDBG watch start
13:11:27.319home] FTDBG readOnce rev=2 ops=0 ready=0 queued=0 cursor=nil metaCursor=22 same=false
13:11:27.320home] FTDBG readOnce read records=5 moves=0 accounts=1
13:11:27.322home] FTDBG remind start
13:11:27.322home] FTDBG remind end
13:11:38.865home] FTDBG readOnce rev=2 ops=0 ready=0 queued=1 cursor=nil metaCursor=22 same=false
```

Первый `remind` здесь занял 16 с — пока висел запрос. Дальше на каждую запись идут `watch tick` → `readOnce` → `records` растёт.

### Шаг 4: «Записи» → «Главная»

Вкладка «Записи» снимает задачу главной (`watch end cancelled=true`), а возврат запускает новую (`watch start`).
- При зависшем `remind` новый `watch()` сразу ждёт старую задачу `reading`, и `readOnce` не вызывается.
- В рабочем случае `readOnce` идёт с `same=false`: `rev` вырос, и данные перечитываются.

Других ошибок не было: ни «Home not read», ни ошибок декодирования, ни «Queue not saved».

## Что предлагаю

- Не ждать напоминания внутри чтения главной: `remind` запускать отдельной задачей (`Task { await remind(...) }`) после `show(.ready)` или вынести из `readOnce`. Так `reading` завершается, и `watch()` доходит до `copy.changes()`.
- Тест: `HomeModel` с `RegularReminderCenter`, у которого `replace` не возвращается. После `store.changed()` главная должна перечитать данные.
