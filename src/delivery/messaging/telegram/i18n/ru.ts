
import { MAX_CAPTURE_TEXT_LENGTH } from '../../../../modules/voiceProcessing/domain/captureTextLimit';

/**
 * Russian language strings for Telegram bot
 */
export const RU = {
  // The boards «Бот · первое сообщение» and «Бот · меню команд» (FT-124)
  commands: {
    start: '<b>Это Kapelka — учёт расходов и доходов.</b>\nПишите траты прямо сюда, как в заметках:\n'
      + '<blockquote><i>кофе 25к, такси 18к нал</i></blockquote>\n\n'
      + 'Можно голосом. Всё сразу попадёт в приложение.\n\n<i>Команды — «/» в поле ввода.</i>',
    help: [
      '<b>Как записывать</b>',
      'Трата и сумма: «такси 18к», «обед 45\u00a0000 картой».',
      'Несколько сразу — через запятую.',
      'Доход: «зарплата 12,5 млн». Доллары: «наушники 55$».',
      'Не сегодня — добавьте «вчера» или дату.',
      'Поменять сумму — напишите «не 25, а 28».',
      '',
      '/today — итоги дня',
      '/month — траты за месяц',
      '/undo — отменить последнюю запись или вопрос бота',
      '/delete_my_data — удалить все мои данные',
    ].join('\n'),
    unknown: 'Такой команды нет. Список — /help',
  },

  // «Удалить мои данные» (#773): asked first, it cannot be undone
  deleteData: {
    question: 'Удалить все ваши данные в Kapelka?\n'
      + 'Записи, счета, категории, цели и настройки удалятся навсегда — вернуть их не получится.',
    confirm: 'Удалить всё',
    keep: 'Оставить',
    kept: 'Хорошо, ничего не удалил.',
    done: 'Готово: все ваши данные удалены.\nЕсли захотите начать заново — просто напишите трату.',
    failed: 'Не получилось удалить данные — ничего не изменилось. Попробуйте ещё раз: /delete_my_data',
  },

  // The debt confirmation of the capture path (messageHandlers, frozen until #266); the rest went with #265
  debt: {
    created: '🤝 Долг записан',
    iOwe: 'Я должен',
    owedToMe: 'Мне должны',
    person: 'Кому',
    personFrom: 'Кто',
    amount: 'Сумма',
    dueDate: 'Вернуть до',
    withTransaction: '+ транзакция создана',
  },

  // A quick-add category button of a message sent before FT-124: the amount comes next
  quickCategories: {
    enterAmount: (category: string) => `${category}\n\nВведите сумму:`,
  },

  // Record messages (FT-122): what the bot says around its confirmations
  record: {
    notFound: 'Не нашёл эту запись.',
    nothingToUndo: 'Отменять нечего: записей из чата пока нет.',
    undone: (what: string) => `Отменил последнюю запись: ${what}`,
    // #281: several records of one message — «Отменил: 2 записи», not «последнюю запись»
    undoneSeveral: (records: string) => `Отменил: ${records}`,
    // #318: /undo while a question with nothing written is open — «Не записал «Такси».»
    notWritten: (names: string) => `Не записал ${names}.`,
    reverted: (count: number) => (count > 1 ? 'Вернул записи.' : 'Вернул запись.'),
    amountNotPositive: 'Сумма должна быть больше нуля.',
    amountTooBig: 'Сумма слишком большая — проверьте её и напишите ещё раз.',
    // FT-224: «25000 300» is two numbers, not 25 000 300
    amountOneNumber: 'Вижу несколько чисел. Напишите одну сумму — например, 25\u00a0000 или 25к.',
    // FT-224: «не 25, а 25000 300» — no question is open: the bot shows how a correction is written
    correctionOneNumber: 'Новая сумма — одно число: «не 25, а 28».',
    noAccountIn: (currency: 'UZS' | 'USD') =>
      currency === 'USD' ? 'Счёта в долларах нет — добавьте его в Kapelka.' : 'Счёта в сумах нет — добавьте его в Kapelka.',
    // FT-123: what was named without an amount, «не 25, а 28»
    withoutAmountNotWritten: (name: string) => `${name} — без суммы, не записал.`,
    // #299: a record of the phrase refused for what it says — by the reason
    notWrittenBecause: {
      amount_too_large: (name: string) => `${name} — сумма больше 1\u00a0000\u00a0000\u00a0000, не записал.`,
      amount_invalid: (name: string) => `${name} — сумма должна быть числом больше нуля, не записал.`,
      refused: (name: string) => `${name} — запись не прошла проверку, не записал.`,
    },
    // Own money moved between two of the user's accounts: a transfer, not a record — the bot does not make transfers
    ownTransfer: (from: string, to: string) => `Перевод ${from}\u00a0→ ${to} не записал: это не трата, а перевод между `
      + 'вашими счетами. Сделайте его в Kapelka: «Счета» → «Перевести» — тогда оба остатка будут верными.',
    skipped: (name: string) => `${name} — пропустил.`,
    writtenSeparately: (name: string) => `${name} — записал отдельным сообщением.`,
    changed: (what: string) => `Изменил: ${what}`,
    correctionOnlyAmount: 'Так можно поменять только сумму: «не 25, а 28». Остальное — кнопка «Изменить» под записью.',
    correctionNotFound: (was: string) => `Не нашёл запись на ${was}. Нажмите «Изменить» под нужной.`,
    correctionWhich: 'Не понял, какую сумму менять. Напишите так: «не 25, а 28».',
    correctionNotAnAmount: 'Новая сумма должна быть числом больше нуля.',
    // #277: a category or an account button drawn before it was hidden or deleted in the app
    categoryGone: 'Этой категории уже нет — выберите другую.',
    accountGone: 'Этого счёта уже нет — выберите другой.',
  },

  // FT-123: nothing to write — with an example of what to write (board «Бот · не понял, не расслышал»)
  capture: {
    notUnderstood: 'Не нашёл, что записать.\nНапишите трату и сумму:\n'
      + '<blockquote><i>такси 18к, обед 45\u00a0000 картой</i></blockquote>\n\n<i>Подробнее — /help</i>',
    notHeard: 'Не расслышал.\nСкажите ещё раз — что купили и сколько, например: «такси восемнадцать тысяч». Или напишите текстом.',
    // #299: the phrase was read, but the database did not take its records — nothing of it is written, so the same
    // message can be sent again. Not «Не нашёл, что записать»: there was something to write
    notSaved: 'Не получилось записать — ничего не сохранил.\nОтправьте это сообщение ещё раз.',
    // #609: the same, with «Отправить ещё раз» under it — the button sends the phrase again with its message's client
    // id, so a write that did land after all is not doubled
    notSavedRetry: 'Не получилось записать — ничего не сохранил.\nНажмите «Отправить ещё раз».',
    retry: 'Отправить ещё раз',
    // The phrase the button would send is gone: deleted, written by someone else, or too old for Telegram to show it
    retryGone: 'Повторить не получится — отправьте сообщение заново.',
    // The person's AI readings for today are spent (#770): nothing written, what to do instead
    aiDailyLimit: (limit: number) =>
      `Сегодня я уже разобрал ${limit} ваших сообщений — это дневной лимит, поэтому не записал.\n`
      + 'Завтра снова. А пока можно ввести вручную в Kapelka.',
    notSavedVoice: 'Не получилось записать — ничего не сохранил.\nСкажите ещё раз или напишите текстом.',
    // #446: the voice could not be converted for the speech recognition — not «сервис не ответил», no service failed
    notConvertedVoice: 'Не получилось открыть голосовое — ничего не записал.\nОтправьте его ещё раз или напишите текстом.',
    // A photo, an audio file, a video note, a video, a document or a sticker: the bot reads none of them (#279)
    unsupported: 'Пока понимаю текст и голосовые. Напишите: такси 18к.',
    // A bank statement or receipt file (xlsx, xls, csv, pdf): the bot does not read it, the iPhone app does (#624)
    statementFile: 'Выписку и чек банка я здесь не читаю — загрузите их в Kapelka на iPhone: на главной кнопка «Сверка» вверху. '
      + 'А сюда пишите траты: такси 18к.',
    // #310: longer than the capture path parses — nothing of it written, so it is safe to send in parts
    tooLong: `Сообщение слишком длинное: разбираю до ${MAX_CAPTURE_TEXT_LENGTH} знаков, поэтому ничего не записал.\n`
      + 'Разделите его на несколько сообщений покороче.',
    tooLongVoice: `Голосовое слишком длинное: разбираю до ${MAX_CAPTURE_TEXT_LENGTH} знаков, поэтому ничего не записал.\n`
      + 'Скажите частями — несколькими голосовыми покороче.',
  },

  // Errors
  errors: {
    generic: 'Произошла ошибка. Попробуйте снова.',
    // The AI or the speech recognition did not answer (no network, a model withdrawn): nothing was written
    aiUnavailable: 'Не получилось разобрать — сервис распознавания сейчас не ответил, поэтому не записал.\n'
      + 'Попробуйте ещё раз через минуту или напишите проще: <i>такси 18к</i>.',
    // A voice that failed for any other reason (#309): what to do next, no emoji; the error's text is for the log
    voiceProcessing: 'Не получилось обработать голосовое.\nСкажите ещё раз или напишите текстом.',
    emptyMessage: 'Напишите трату и сумму, например: такси 18к.',
    // The amount after a quick-add category button of an old message, when the text is not one (HTML)
    amountExpected: 'Напишите сумму, например: <b>25к</b> или <b>25 000</b>.',
    // A press of a button no handler knows — of a message from an older version of the bot
    staleButton: 'Эта кнопка больше не работает.',
  },

} as const;

/**
 * Format currency amount
 */
export function formatAmount(amount: number, showSign = false): string {
  const fmt = new Intl.NumberFormat('ru-RU');
  const formatted = fmt.format(Math.abs(amount));

  if (showSign && amount > 0) {
    return `+${formatted}`;
  }
  if (amount < 0) {
    return `-${formatted}`;
  }
  return formatted;
}
