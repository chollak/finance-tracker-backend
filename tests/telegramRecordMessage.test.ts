import {
  formatRecordMessage,
  itemName,
  RecordMessageInput,
  RecordView,
  shownNote,
} from '../src/delivery/messaging/telegram/formatters/recordMessage';
import { recordKeyboard } from '../src/delivery/messaging/telegram/keyboards/recordKeyboard';
import { MAX_CAPTURE_TEXT_LENGTH } from '../src/modules/voiceProcessing/domain/captureTextLimit';

/**
 * The bot's record message (FT-122): BotRecord text and BotKeyboard buttons, as on the boards «Бот ·
 * запись текстом и голосом», «Бот · исправление записи», «Бот · выбор категории», «Бот · «не 25, а 28»
 * и /undo» and «Бот · доход, доллары, отмена».
 */

const NB = ' ';
const MINUS = '−';
const TODAY = '2026-10-14';

function record(overrides: Partial<RecordView> = {}): RecordView {
  return {
    id: 'tx-1',
    type: 'expense',
    semanticType: 'expense',
    amountMinor: 2_400_000,
    currency: 'UZS',
    categoryId: 'cat-transport',
    categoryName: 'Транспорт',
    note: 'такси',
    accountId: 'acc-cash',
    accountName: 'Наличные',
    date: TODAY,
    needsReview: false,
    cancelled: false,
    ...overrides,
  };
}

const EXPENSE_CATEGORIES = [
  ['cat-groceries', 'Продукты'], ['cat-cafe', 'Кафе'], ['cat-transport', 'Транспорт'], ['cat-home', 'Дом'],
  ['cat-phone', 'Связь'], ['cat-health', 'Здоровье'], ['cat-shopping', 'Покупки'], ['cat-other', 'Другое'],
].map(([id, name]) => ({ id, name, type: 'expense' as const }));
const INCOME_CATEGORIES = [
  ['inc-salary', 'Зарплата'], ['inc-freelance', 'Фриланс'], ['inc-business', 'Бизнес'], ['inc-interest', 'Проценты'],
  ['inc-cashback', 'Кэшбэк'], ['inc-gifts', 'Подарки'], ['inc-refund', 'Возврат'], ['inc-other', 'Другое'],
].map(([id, name]) => ({ id, name, type: 'income' as const }));
const ACCOUNTS = [
  { id: 'acc-cash', name: 'Наличные', currency: 'UZS' as const },
  { id: 'acc-card', name: 'Карта', currency: 'UZS' as const },
  { id: 'acc-usd', name: 'Доллары', currency: 'USD' as const },
];

function input(overrides: Partial<RecordMessageInput> = {}): RecordMessageInput {
  return {
    records: [record()],
    mode: 'confirm',
    state: { selected: 0, guessed: [] },
    heard: null,
    today: TODAY,
    categories: [...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES],
    accounts: ACCOUNTS,
    recordUrl: id => `https://miniapp.test/?record=${id}`,
    ...overrides,
  };
}

interface Button { text: string; callback_data?: string; web_app?: { url: string } }

function rows(value: RecordMessageInput): Button[][] {
  return recordKeyboard(value) as Button[][];
}

function labels(value: RecordMessageInput): string[][] {
  return rows(value).map(row => row.map(button => button.text));
}

function data(value: RecordMessageInput): string[][] {
  return rows(value).map(row => row.map(button => button.callback_data ?? `link:${button.web_app?.url}`));
}

// What Telegram draws as an emoji picture. The text arrow «↗» of app links and «✓» are not emoji.
const EMOJI = /\p{Emoji_Presentation}|\uFE0F/u;

describe('BotRecord text (FT-122)', () => {
  it('confirms one expense in three lines: bold amount, category and note, account and absolute date', () => {
    expect(formatRecordMessage(input())).toBe(
      `<b>Расход ${MINUS}24${NB}000${NB}сум</b>\nТранспорт · «Такси»\nНаличные · 14${NB}октября`
    );
  });

  it('quotes what it heard after a voice message', () => {
    const text = formatRecordMessage(input({
      records: [record({ amountMinor: 18_640_000, categoryName: 'Продукты', note: 'Супермаркет', accountName: 'Карта' })],
      heard: 'Супермаркет сто восемьдесят шесть тысяч четыреста, картой',
    }));

    expect(text).toBe(
      `<b>Расход ${MINUS}186${NB}400${NB}сум</b>\nПродукты · «Супермаркет»\nКарта · 14${NB}октября\n`
      + '<blockquote><i>Расслышал: «Супермаркет сто восемьдесят шесть тысяч четыреста, картой»</i></blockquote>'
    );
  });

  it('writes income with a plus and leaves out a note that only repeats the category', () => {
    const text = formatRecordMessage(input({
      records: [record({ type: 'income', semanticType: 'income', amountMinor: 320_000_000, categoryName: 'Фриланс', note: 'фриланс', accountName: 'Карта', date: '2026-10-15' })],
      today: '2026-10-15',
    }));

    expect(text).toBe(`<b>Доход +3${NB}200${NB}000${NB}сум</b>\nФриланс\nКарта · 15${NB}октября`);
  });

  it('writes dollars with cents and the unit', () => {
    const text = formatRecordMessage(input({
      records: [record({ amountMinor: 5_500, currency: 'USD', categoryName: 'Покупки', note: 'наушники', accountName: 'Доллары' })],
    }));

    expect(text.split('\n')[0]).toBe(`<b>Расход ${MINUS}55,00${NB}USD</b>`);
    expect(text).toContain('Покупки · «Наушники»\nДоллары · 14');
  });

  it('always writes the date itself, never «сегодня» or «вчера»; another year gets its year', () => {
    expect(formatRecordMessage(input({ records: [record({ date: '2026-10-13' })] }))).toContain(`Наличные · 13${NB}октября`);
    expect(formatRecordMessage(input({ records: [record({ date: '2025-12-31' })] }))).toContain(`Наличные · 31${NB}декабря 2025`);
    expect(formatRecordMessage(input())).not.toMatch(/сегодня|вчера/i);
  });

  it('marks a category the parse guessed with «?»', () => {
    const text = formatRecordMessage(input({
      records: [record({ id: 'tx-uzum', categoryName: 'Покупки', note: 'Uzum', accountName: 'Карта' })],
      state: { selected: 0, guessed: ['tx-uzum'] },
    }));

    expect(text).toContain('Покупки? · «Uzum»');
  });

  it('puts several records of one phrase into one message, a line each', () => {
    const text = formatRecordMessage(input({
      records: [
        record({ id: 'tx-1', amountMinor: 2_500_000, categoryName: 'Кафе', note: 'кофе', accountName: 'Карта', date: '2026-10-16' }),
        record({ id: 'tx-2', amountMinor: 1_800_000, categoryName: 'Транспорт', note: 'такси', accountName: 'Карта', date: '2026-10-16' }),
      ],
      today: '2026-10-16',
    }));

    expect(text).toBe(
      `<b>Расходы ${MINUS}43${NB}000${NB}сум · 2 записи</b>\n`
      + `${MINUS}25${NB}000 · Кафе · «Кофе»\n`
      + `${MINUS}18${NB}000 · Транспорт · «Такси»\n`
      + `Карта · 16${NB}октября`
    );
  });

  it('gives each of several records its own account and date when they differ', () => {
    const text = formatRecordMessage(input({
      records: [
        record({ id: 'tx-1', amountMinor: 2_500_000, categoryName: 'Кафе', note: 'кофе', accountName: 'Карта' }),
        record({ id: 'tx-2', amountMinor: 1_800_000, note: 'такси', accountName: 'Наличные' }),
      ],
    }));

    expect(text).toContain(`${MINUS}25${NB}000 · Кафе · «Кофе» · Карта · 14${NB}октября`);
    expect(text).toContain(`${MINUS}18${NB}000 · Транспорт · «Такси» · Наличные · 14${NB}октября`);
  });

  it('strikes a cancelled record through and says it is gone from the app', () => {
    const text = formatRecordMessage(input({
      records: [record({ amountMinor: 1_800_000, cancelled: true, date: '2026-10-18' })],
      heard: 'такси восемнадцать тысяч',
      today: '2026-10-18',
    }));

    expect(text).toBe(
      `<s><b>Расход ${MINUS}18${NB}000${NB}сум</b></s>\n<s>Транспорт · «Такси»</s>\n<s>Наличные · 18${NB}октября</s>\n\n`
      + 'Отменено — в приложении этой записи нет.'
    );
  });

  it('strikes one cancelled record of several and keeps the others', () => {
    const text = formatRecordMessage(input({
      records: [
        record({ id: 'tx-1', amountMinor: 2_500_000, categoryName: 'Кафе', note: 'кофе' }),
        record({ id: 'tx-2', amountMinor: 1_800_000, note: 'такси', cancelled: true }),
      ],
    }));

    expect(text.split('\n')[0]).toBe(`<b>Расходы ${MINUS}25${NB}000${NB}сум · 1 запись</b>`);
    expect(text).toContain(`<s>${MINUS}18${NB}000 · Транспорт · «Такси»</s>`);
    expect(text).not.toContain('Отменено');
  });

  it('says the last change in italics under the record', () => {
    const text = formatRecordMessage(input({ state: { selected: 0, guessed: [], changed: `Сумма изменена: было 25${NB}000` } }));

    expect(text.endsWith(`\n\n<i>Сумма изменена: было 25${NB}000.</i>`)).toBe(true);
  });

  it('asks what to change, which category, account, date or amount', () => {
    // FT-123: the amount can be changed by text too
    expect(formatRecordMessage(input({ mode: 'edit' }))).toMatch(new RegExp(`\\n\\n<i>Что изменить\\? Сумму можно и текстом: «не 24${NB}000, а …»\\.</i>$`));
    expect(formatRecordMessage(input({ mode: 'category' }))).toMatch(/\n\n<i>Выберите категорию:<\/i>$/);
    expect(formatRecordMessage(input({ mode: 'category', state: { selected: 0, guessed: [], pickType: 'income' } })))
      .toMatch(/\n\n<i>Выберите категорию дохода:<\/i>$/);
    expect(formatRecordMessage(input({ mode: 'account' }))).toMatch(/\n\n<i>Выберите счёт:<\/i>$/);
    expect(formatRecordMessage(input({ mode: 'date' }))).toMatch(/\n\n<i>Когда это было\?<\/i>$/);
    expect(formatRecordMessage(input({ mode: 'amount' }))).toMatch(/\n\n<b>Напишите новую сумму — например, 150к\.<\/b>$/);
    expect(formatRecordMessage(input({ mode: 'amount', records: [record({ currency: 'USD', amountMinor: 5_500, accountName: 'Доллары' })] })))
      .toMatch(/например, 60\$\.<\/b>$/);
  });

  it('names the record being changed when the message has several, and marks its line', () => {
    const text = formatRecordMessage(input({
      mode: 'edit',
      state: { selected: 1, guessed: [] },
      records: [
        record({ id: 'tx-1', amountMinor: 2_500_000, categoryName: 'Кафе', note: 'кофе' }),
        record({ id: 'tx-2', amountMinor: 1_800_000, note: 'такси' }),
      ],
    }));

    expect(text).toContain(`<b>${MINUS}18${NB}000 · Транспорт · «Такси»</b>`);
    expect(text).toMatch(/<i>Меняем «Такси»\. Что именно\?<\/i>$/);
  });

  it('says a transfer does not count as spending', () => {
    const text = formatRecordMessage(input({
      records: [record({ semanticType: 'own_transfer', categoryName: 'Другое', note: 'перевёл на Humo', amountMinor: 50_000_000 })],
    }));

    expect(text).toContain('\nНе входит в расходы.');
  });

  it('escapes what people typed so it cannot break the message', () => {
    const text = formatRecordMessage(input({ records: [record({ note: '<b>кофе</b> & чай' })], heard: '<i>кофе</i>' }));

    expect(text).toContain('«&lt;b&gt;кофе&lt;/b&gt; &amp; чай»');
    expect(text).toContain('Расслышал: «&lt;i&gt;кофе&lt;/i&gt;»');
  });

  it('has no emoji in any state', () => {
    for (const mode of ['confirm', 'edit', 'category', 'account', 'date', 'amount'] as const) {
      const value = input({ mode, heard: 'такси' });
      expect(formatRecordMessage(value)).not.toMatch(EMOJI);
      expect(labels(value).flat().join(' ')).not.toMatch(EMOJI);
    }
    const cancelled = input({ records: [record({ cancelled: true })] });
    expect(formatRecordMessage(cancelled)).not.toMatch(EMOJI);
    expect(labels(cancelled).flat().join(' ')).not.toMatch(EMOJI);
  });
});

describe('BotKeyboard under a record (FT-122)', () => {
  it('one record: «Изменить | Отменить»', () => {
    expect(labels(input())).toEqual([['Изменить', 'Отменить']]);
    expect(data(input())).toEqual([['r:e', 'r:x']]);
  });

  it('several records: a button per record, amount first, then «Отменить все»', () => {
    const value = input({
      records: [
        record({ id: 'tx-1', amountMinor: 2_500_000, categoryName: 'Кафе', note: 'кофе' }),
        record({ id: 'tx-2', amountMinor: 4_500_000, categoryName: 'Кафе', note: 'обед' }),
      ],
    });

    expect(labels(value)).toEqual([[`${MINUS}25${NB}000 · «Кофе»`], [`${MINUS}45${NB}000 · «Обед»`], ['Отменить все']]);
    expect(data(value)).toEqual([['r:p:0'], ['r:p:1'], ['r:x']]);
  });

  it('several records with one cancelled: «Вернуть «…»» for it', () => {
    const value = input({
      records: [
        record({ id: 'tx-1', amountMinor: 2_500_000, categoryName: 'Кафе', note: 'кофе' }),
        record({ id: 'tx-2', amountMinor: 1_800_000, note: 'такси', cancelled: true }),
      ],
    });

    expect(labels(value)).toEqual([[`${MINUS}25${NB}000 · «Кофе»`], ['Вернуть «Такси»'], ['Отменить все']]);
    expect(data(value)).toEqual([['r:p:0'], ['r:v:1'], ['r:x']]);
  });

  it('«Изменить»: every field within reach, the app link alone in its row, cancel last', () => {
    const value = input({ mode: 'edit' });

    expect(labels(value)).toEqual([
      ['Сумму', 'Категорию'],
      ['Счёт', 'Дату'],
      ['Открыть в Kapelka ↗'],
      ['Готово'],
      ['Отменить запись'],
    ]);
    expect(data(value)).toEqual([
      ['r:f:amount', 'r:f:category'],
      ['r:f:account', 'r:f:date'],
      ['link:https://miniapp.test/?record=tx-1'],
      ['r:ok'],
      ['r:x'],
    ]);
    for (const row of rows(value)) expect(row.length).toBeLessThanOrEqual(2);
  });

  it('«Изменить» has no «Счёт» when there is nothing to choose from, and no link without the Mini App', () => {
    const value = input({ mode: 'edit', accounts: [ACCOUNTS[0], ACCOUNTS[2]], recordUrl: () => undefined });

    expect(labels(value)).toEqual([['Сумму', 'Категорию'], ['Дату'], ['Готово'], ['Отменить запись']]);
  });

  it('«Изменить» on one of several cancels only that one', () => {
    const value = input({
      mode: 'edit',
      state: { selected: 1, guessed: [] },
      records: [record({ id: 'tx-1', note: 'кофе' }), record({ id: 'tx-2', note: 'такси' })],
    });

    expect(labels(value)[labels(value).length - 1]).toEqual(['Отменить «Такси»']);
    expect(data(value)[2]).toEqual(['link:https://miniapp.test/?record=tx-2']);
  });

  it('categories two in a row, the current one ticked, «Это доход | ‹ Назад» last', () => {
    const value = input({ mode: 'category' });

    expect(labels(value)).toEqual([
      ['Продукты', 'Кафе'],
      ['✓ Транспорт', 'Дом'],
      ['Связь', 'Здоровье'],
      ['Покупки', 'Другое'],
      ['Это доход', '‹ Назад'],
    ]);
    expect(data(value)[0]).toEqual(['r:c:cat-groceries', 'r:c:cat-cafe']);
    expect(data(value)[4]).toEqual(['r:t', 'r:b']);
  });

  it('«Это доход» shows the income categories and offers «Это расход»; a guessed category is not ticked', () => {
    const value = input({ mode: 'category', state: { selected: 0, guessed: [], pickType: 'income' } });

    expect(labels(value)).toEqual([
      ['Зарплата', 'Фриланс'],
      ['Бизнес', 'Проценты'],
      ['Кэшбэк', 'Подарки'],
      ['Возврат', 'Другое'],
      ['Это расход', '‹ Назад'],
    ]);
    const guessed = input({ mode: 'category', state: { selected: 0, guessed: ['tx-1'] } });
    expect(labels(guessed).flat()).not.toContain('✓ Транспорт');
  });

  it('accounts of the record’s currency, the current one ticked', () => {
    const value = input({ mode: 'account' });

    expect(labels(value)).toEqual([['✓ Наличные', 'Карта'], ['‹ Назад']]);
    expect(data(value)).toEqual([['r:a:acc-cash', 'r:a:acc-card'], ['r:b']]);
  });

  it('dates: today, yesterday, the day before, another date in the app', () => {
    const value = input({ mode: 'date', records: [record({ date: '2026-10-13' })] });

    expect(labels(value)).toEqual([['Сегодня', '✓ Вчера'], ['Позавчера'], ['Другая дата ↗'], ['‹ Назад']]);
    expect(data(value)).toEqual([
      ['r:d:2026-10-14', 'r:d:2026-10-13'],
      ['r:d:2026-10-12'],
      ['link:https://miniapp.test/?record=tx-1'],
      ['r:b'],
    ]);
  });

  it('the amount question has only «‹ Назад»', () => {
    expect(labels(input({ mode: 'amount' }))).toEqual([['‹ Назад']]);
  });

  it('a cancelled record: «Вернуть»; several: «Вернуть все»', () => {
    expect(labels(input({ records: [record({ cancelled: true })] }))).toEqual([['Вернуть']]);
    expect(data(input({ records: [record({ cancelled: true })] }))).toEqual([['r:v']]);
    expect(labels(input({ records: [record({ id: 'a', cancelled: true }), record({ id: 'b', cancelled: true })] }))).toEqual([['Вернуть все']]);
  });

  it('keeps every callback within Telegram’s 64 bytes', () => {
    const uuid = '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b';
    const value = input({
      mode: 'category',
      categories: [{ id: uuid, name: 'Кафе', type: 'expense' }],
      records: [record({ categoryId: uuid })],
    });

    for (const button of rows(value).flat()) {
      if (button.callback_data) expect(Buffer.byteLength(button.callback_data)).toBeLessThanOrEqual(64);
    }
  });
});

describe('BotRecord clarifications (FT-123)', () => {
  const uzum = record({ id: 'tx-uzum', amountMinor: 18_000_000, categoryName: 'Покупки', note: 'Uzum', accountName: 'Карта', date: '2026-10-16' });
  const guessed = (ids: string[]) => ({ selected: 0, guessed: ids });

  it('asks about a guessed category in words, after an empty line: «Записал в «Покупки» — верно?»', () => {
    const value = input({ records: [uzum], state: guessed(['tx-uzum']), today: '2026-10-16' });

    expect(formatRecordMessage(value)).toBe(
      `<b>Расход ${MINUS}180${NB}000${NB}сум</b>\nПокупки? · «Uzum»\nКарта · 16${NB}октября\n\nЗаписал в «Покупки» — верно?`
    );
    expect(labels(value)).toEqual([['Да, верно', 'Другая'], ['Изменить', 'Отменить']]);
  });

  it('says it did not know the category when the guess is «Другое»: «Категорию не узнал»', () => {
    const value = input({
      records: [record({ id: 'tx-cut', amountMinor: 5_000_000, categoryId: 'cat-other', categoryName: 'Другое', categoryIsOther: true, note: 'стрижка' })],
      state: guessed(['tx-cut']),
    });

    expect(formatRecordMessage(value)).toBe(
      `<b>Расход ${MINUS}50${NB}000${NB}сум</b>\nДругое · «Стрижка»\nНаличные · 14${NB}октября\n\nКатегорию не узнал — записал в «Другое».`
    );
    expect(labels(value)).toEqual([['Выбрать категорию'], ['Изменить', 'Отменить']]);
  });

  it('asks nothing once the guess is confirmed or changed, and nothing for one of several', () => {
    expect(formatRecordMessage(input({ records: [uzum], today: '2026-10-16' }))).not.toContain('верно?');
    const several = input({
      records: [uzum, record({ id: 'tx-2', amountMinor: 2_500_000, categoryName: 'Кафе', note: 'кофе', accountName: 'Карта', date: '2026-10-16' })],
      state: guessed(['tx-uzum']),
      today: '2026-10-16',
    });
    expect(formatRecordMessage(several)).toContain(`${MINUS}180${NB}000 · Покупки? · «Uzum»`);
    expect(formatRecordMessage(several)).not.toContain('верно?');
  });

  it('says in italics right under the amount that «45» was read as 45 000', () => {
    const value = input({
      records: [record({ id: 'tx-lunch', amountMinor: 4_500_000, categoryName: 'Кафе', note: 'обед' })],
      state: { selected: 0, guessed: [], assumed: { 'tx-lunch': { written: '45', amountMinor: 4_500_000 } } },
    });

    expect(formatRecordMessage(value)).toBe(
      `<b>Расход ${MINUS}45${NB}000${NB}сум</b>\n<i>«45» понял как 45${NB}000${NB}сум.</i>\nКафе · «Обед»\nНаличные · 14${NB}октября`
    );
  });

  it('among several, marks the amount with «?» and says so under its line; a changed amount drops it', () => {
    const state = { selected: 0, guessed: [], assumed: { 'tx-lunch': { written: '45', amountMinor: 4_500_000 } } };
    const coffee = record({ id: 'tx-coffee', amountMinor: 2_500_000, categoryName: 'Кафе', note: 'кофе', accountName: 'Карта', date: '2026-10-16' });
    const lunch = record({ id: 'tx-lunch', amountMinor: 4_500_000, categoryName: 'Кафе', note: 'обед', accountName: 'Карта', date: '2026-10-16' });

    expect(formatRecordMessage(input({ records: [coffee, lunch], state, today: '2026-10-16' }))).toBe(
      `<b>Расходы ${MINUS}70${NB}000${NB}сум · 2 записи</b>\n`
      + `${MINUS}25${NB}000 · Кафе · «Кофе»\n`
      + `${MINUS}45${NB}000? · Кафе · «Обед»\n`
      + `<i>«45» понял как 45${NB}000${NB}сум.</i>\n`
      + `Карта · 16${NB}октября`
    );
    const changed = formatRecordMessage(input({ records: [coffee, { ...lunch, amountMinor: 5_000_000 }], state, today: '2026-10-16' }));
    expect(changed).not.toContain('понял как');
    expect(changed).not.toContain('?');
  });

  it('asks «Сколько?» for what was named without an amount, «Пропустить» before «Отменить все» — as on the board', () => {
    const value = input({
      records: [
        record({ id: 'tx-coffee', amountMinor: 2_500_000, categoryName: 'Кафе', note: 'Кофе', accountName: 'Карта', date: '2026-10-16' }),
        record({ id: 'tx-lunch', amountMinor: 4_500_000, categoryName: 'Кафе', note: 'Обед', accountName: 'Карта', date: '2026-10-16' }),
      ],
      state: {
        selected: 0,
        guessed: [],
        assumed: { 'tx-lunch': { written: '45', amountMinor: 4_500_000 } },
        missing: [{ description: 'такси', category: 'Транспорт', type: 'expense' }],
      },
      today: '2026-10-16',
    });

    expect(formatRecordMessage(value)).toBe(
      `<b>Расходы ${MINUS}70${NB}000${NB}сум · 2 записи</b>\n`
      + `${MINUS}25${NB}000 · Кафе · «Кофе»\n`
      + `${MINUS}45${NB}000? · Кафе · «Обед»\n`
      + `<i>«45» понял как 45${NB}000${NB}сум.</i>\n`
      + `Карта · 16${NB}октября\n\n`
      + '«Такси» — без суммы. Сколько? Напишите числом.'
    );
    expect(labels(value)).toEqual([
      [`${MINUS}25${NB}000 · «Кофе»`],
      [`${MINUS}45${NB}000 · «Обед»`],
      ['Пропустить «Такси»'],
      ['Отменить все'],
    ]);
  });

  it('a phrase that only names something without an amount: bold, «Сколько?», «Не записывать»', () => {
    const value = input({ records: [], state: { selected: 0, guessed: [], missing: [{ description: 'такси', category: 'Транспорт', type: 'expense' }] } });

    expect(formatRecordMessage(value)).toBe('<b>«Такси» — без суммы.</b>\nСколько? Напишите числом.');
    expect(labels(value)).toEqual([['Не записывать']]);
  });

  it('writes what was not recorded, under the records', () => {
    const value = input({ state: { selected: 0, guessed: [], notes: ['«Обед» — без суммы, не записал.'] } });

    expect(formatRecordMessage(value)).toBe(
      `<b>Расход ${MINUS}24${NB}000${NB}сум</b>\nТранспорт · «Такси»\nНаличные · 14${NB}октября\n\n«Обед» — без суммы, не записал.`
    );
  });

  describe('a large amount', () => {
    const coffee = record({ id: 'tx-big', amountMinor: 2_500_000_000, categoryName: 'Кафе', note: 'кофе', accountName: 'Карта', cancelled: true, date: '2026-10-17' });

    it('is not written until confirmed: «Пока не записал — сумма верная?», the buttons of the board', () => {
      const value = input({ records: [coffee], mode: 'large', state: { selected: 0, guessed: [], large: { index: 0 } }, today: '2026-10-17' });

      expect(formatRecordMessage(value)).toBe(
        `<b>Сумма большая: ${MINUS}25${NB}000${NB}000${NB}сум за «Кофе».</b>\nПока не записал — сумма верная?\n\n<i>Если сумма другая — напишите её.</i>`
      );
      expect(labels(value)).toEqual([[`Это 25${NB}000${NB}сум`], ['Да, верная'], ['Не записывать']]);
    });

    it('drops the typing hint once another text came, and keeps the buttons', () => {
      const value = input({ records: [coffee], mode: 'large', state: { selected: 0, guessed: [], large: { index: 0, replyClosed: true } } });

      expect(formatRecordMessage(value)).not.toContain('напишите её');
      expect(labels(value)).toHaveLength(3);
    });

    it('with several records nothing of the message is written, and what had no amount is said', () => {
      const value = input({
        records: [coffee, record({ id: 'tx-2', amountMinor: 1_800_000, cancelled: true })],
        mode: 'large',
        state: { selected: 0, guessed: [], large: { index: 0 }, notes: ['«Обед» — без суммы, не записал.'] },
      });

      expect(formatRecordMessage(value)).toBe(
        `<b>Сумма большая: ${MINUS}25${NB}000${NB}000${NB}сум за «Кофе».</b>\n`
        + 'Пока ничего из сообщения не записал — сумма верная?\n'
        + '«Обед» — без суммы, не записал.\n\n'
        + '<i>Если сумма другая — напишите её.</i>'
      );
    });

    it('«Не записывать»: struck through, «Не записал.», no buttons', () => {
      const value = input({ records: [], declined: [coffee], state: { selected: 0, guessed: [], declined: ['tx-big'] } });

      expect(formatRecordMessage(value)).toBe(`<s><b>Сумма большая: ${MINUS}25${NB}000${NB}000${NB}сум за «Кофе».</b></s>\n\nНе записал.`);
      expect(labels(value)).toEqual([]);
    });

    it('«Не записывать» of one of several: the others stay, a line says what was not written', () => {
      const value = input({ records: [record()], declined: [coffee], state: { selected: 0, guessed: [], declined: ['tx-big'] } });

      expect(formatRecordMessage(value)).toBe(
        `<b>Расход ${MINUS}24${NB}000${NB}сум</b>\nТранспорт · «Такси»\nНаличные · 14${NB}октября\n\n«Кофе» на ${MINUS}25${NB}000${NB}000${NB}сум не записал.`
      );
      expect(labels(value)).toEqual([['Изменить', 'Отменить']]);
    });
  });

  it('keeps callbacks within Telegram’s 64 bytes and has no emoji', () => {
    const values = [
      input({ records: [uzum], state: guessed(['tx-uzum']) }),
      input({ records: [], state: { selected: 0, guessed: [], missing: [{ description: 'такси', category: 'Транспорт', type: 'expense' }] } }),
      input({ records: [record({ cancelled: true, amountMinor: 2_500_000_000 })], mode: 'large', state: { selected: 0, guessed: [], large: { index: 0 } } }),
    ];
    for (const value of values) {
      for (const button of rows(value).flat()) expect(Buffer.byteLength(button.callback_data ?? '', 'utf8')).toBeLessThanOrEqual(64);
      expect(formatRecordMessage(value)).not.toMatch(EMOJI);
      expect(labels(value).flat().join(' ')).not.toMatch(EMOJI);
    }
  });
});

/**
 * #310: Telegram refuses a message over 4096 characters — after the records are written, so the person sent it again
 * and got a duplicate. What was heard is cut with «…»; the longest heard text the bot parses, with 20 records, fits.
 */
describe('a long heard text (#310)', () => {
  const TELEGRAM_MAX_LENGTH = 4096;
  const heard = 'кофе тридцать тысяч и такси восемнадцать тысяч '.repeat(60).slice(0, MAX_CAPTURE_TEXT_LENGTH);

  function quote(text: string): string {
    return /Расслышал: «([^»]*)»/.exec(text)?.[1] ?? '';
  }

  it('cuts the quote with «…» and keeps a short one whole', () => {
    const cut = quote(formatRecordMessage(input({ heard })));
    expect(cut.length).toBeLessThan(heard.length);
    expect(cut.endsWith('…')).toBe(true);
    expect(heard.startsWith(cut.slice(0, -1))).toBe(true);

    expect(quote(formatRecordMessage(input({ heard: 'такси восемнадцать тысяч' })))).toBe('такси восемнадцать тысяч');
  });

  // #559: cut by UTF-16 units, an emoji at the border left half of its pair and Telegram refused the message
  it('does not leave half of an emoji in the quote, the note or the item name', () => {
    const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
    const smile = '😀';
    const note = `${'а'.repeat(38)}${smile}${'б'.repeat(20)}`;

    expect(quote(formatRecordMessage(input({ heard: `${'а'.repeat(498)}${smile}${'б'.repeat(100)}` })))).not.toMatch(loneSurrogate);
    expect(shownNote({ note, categoryName: 'Кафе' })).not.toMatch(loneSurrogate);
    expect(itemName({ description: note })).not.toMatch(loneSurrogate);
  });

  it('with 20 records and the longest heard text the bot parses, the message fits in 4096 characters', () => {
    // As long as a record line gets: a 40-character note, a guessed category, its own account and date, to check
    const records = Array.from({ length: 20 }, (_, index) => record({
      id: `tx-${index}`,
      amountMinor: 123_456_789_00 + index,
      note: `Продукты в супермаркете у дома номер ${index} и ещё`,
      categoryName: 'Здоровье',
      accountName: index % 2 ? 'Наличные' : 'Карта',
      date: `2025-12-${String(index + 1).padStart(2, '0')}`,
      needsReview: true,
    }));
    const text = formatRecordMessage(input({
      records,
      heard,
      state: { selected: 0, guessed: records.map(one => one.id) },
    }));

    expect(text).toContain('20 записей');
    expect(text).toContain('Расслышал: «');
    expect(text.length).toBeLessThanOrEqual(TELEGRAM_MAX_LENGTH);
  });
});
