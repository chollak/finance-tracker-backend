import { describe, expect, it } from 'vitest';
import type { Account } from '@/entities/account';
import type { Category } from '@/entities/category';
import { addDays, toLocalDate } from '@/shared/lib/dates';
import { MINUS, NBSP } from '@/shared/lib/money';
import type { CapturedTransaction, QuickCaptureResult } from './types';
import {
  accountChoices,
  applyConversion,
  capturedToast,
  categoryChoices,
  chooseAccount,
  chooseCategory,
  chooseDate,
  liveItems,
  removedToast,
  removeItem,
  restoreItem,
  revertChange,
  reviewModel,
  reviewSessionFrom,
  type ReviewContext,
  type ReviewSession,
} from './captureReview';

/**
 * FT-114, boards «Проверка записей» and «Проверка · категория под вопросом»: several records of one phrase
 * are checked on one screen. The AI's guess of a category is «Кафе ?» until it is confirmed or changed in
 * the picker; «"45" понял как 45 000 сум» comes from the capture's `assumptions`; every change is a patch
 * of the record already saved.
 */

const TODAY = toLocalDate(new Date(2026, 9, 14));
const YESTERDAY = addDays(TODAY, -1);

function category(id: string, type: Category['type'], name: string, color: Category['color'], presetKey: string): Category {
  return { id, type, name, color, isHidden: false, isOther: presetKey.startsWith('other'), sortOrder: 10, presetKey };
}

// In the starters' order: «Продукты», «Кафе», «Транспорт», …, «Другое» last
const CATEGORIES: Category[] = [
  category('c-gro', 'expense', 'Продукты', 'peach', 'groceries'),
  category('c-cafe', 'expense', 'Кафе', 'rose', 'cafe'),
  category('c-tr', 'expense', 'Транспорт', 'sky', 'transport'),
  category('c-other', 'expense', 'Другое', 'mist', 'other'),
  category('c-sal', 'income', 'Зарплата', 'mint', 'salary'),
  category('c-fr', 'income', 'Фриланс', 'lilac', 'freelance'),
].map((item, index) => ({ ...item, sortOrder: (index + 1) * 10 }));

function account(id: string, name: string, overrides: Partial<Account> = {}): Account {
  return {
    id, name, kind: 'card', currency: 'UZS', openingBalanceMinor: 0, openingDate: '2026-10-01', isHidden: false,
    sortOrder: 10, balanceMinor: 0, ...overrides,
  };
}

const ACCOUNTS: Account[] = [
  account('cash', 'Наличные', { kind: 'cash', balanceMinor: 125_000_000 }),
  account('card', 'Карта', { balanceMinor: 318_000_000 }),
  account('usd', 'Доллары', { kind: 'cash', currency: 'USD', balanceMinor: 42_000 }),
  account('old', 'Старая карта', { isHidden: true }),
];

const CONTEXT: ReviewContext = { categories: CATEGORIES, accounts: ACCOUNTS, rateMinor: 1_265_000, today: TODAY };

function captured(overrides: Partial<CapturedTransaction>): CapturedTransaction {
  return {
    id: 'x', amount: 0, type: 'expense', semanticType: 'expense', category: 'Другое', date: TODAY, needsReview: false,
    countsAsRealExpense: true, ...overrides,
  };
}

/** The phrase of the board: three records, the coffee's category guessed. */
const BOARD: QuickCaptureResult = {
  status: 'saved',
  text: 'кофе 25к, такси до работы 18 тысяч наличными, вчера пришло 300 долларов за лендинг',
  transactions: [
    captured({
      id: 'a', amount: 25000, amountMinor: 2_500_000, currency: 'UZS', category: 'Кафе', categoryId: 'c-cafe', accountId: 'card',
      description: 'кофе', assumptions: [{ kind: 'category', name: 'Кафе' }, { kind: 'account', name: 'Карта', reason: 'default' }],
    }),
    captured({
      id: 'b', amount: 18000, amountMinor: 1_800_000, currency: 'UZS', category: 'Транспорт', categoryId: 'c-tr', accountId: 'cash',
      description: 'такси до работы', assumptions: [{ kind: 'account', name: 'Наличные', reason: 'hint' }],
    }),
    captured({
      id: 'c', type: 'income', semanticType: 'income', amount: 300, amountMinor: 30_000, currency: 'USD', category: 'Фриланс',
      categoryId: 'c-fr', accountId: 'usd', description: 'за лендинг', date: YESTERDAY, countsAsRealExpense: false,
    }),
  ],
  debts: [],
  ack: { title: 'Записал', summary: '', actions: [] },
  review: { reasons: [] },
};

const board = (): ReviewSession => reviewSessionFrom(BOARD, CATEGORIES);
const text = (value: string) => value.replace(/\s+/g, ' ');

describe('the records of one phrase', () => {
  it('are checked on one screen, under the phrase itself', () => {
    const model = reviewModel(board(), CONTEXT);

    expect(model.text).toBe(`«${BOARD.text}»`);
    expect(model.items).toHaveLength(3);
    expect(model.summary).toBe('3 операции · 1 проверить');
    expect(model.save).toEqual({ label: 'Сохранить 3 операции', ready: true });
  });

  it('each show the signed amount with its unit, the note, the category, the account and the date', () => {
    const [coffee, taxi, landing] = reviewModel(board(), CONTEXT).items;

    expect(coffee).toMatchObject({ amount: `${MINUS}25${NBSP}000`, unit: 'сум', tone: 'expense', note: 'кофе' });
    expect(coffee.account.name).toBe('Карта');
    expect(coffee.date.label).toBe('Сегодня');
    expect(taxi).toMatchObject({ amount: `${MINUS}18${NBSP}000`, note: 'такси до работы' });
    expect(taxi.category).toMatchObject({ name: 'Транспорт', color: 'sky', guessed: false });
    expect(taxi.account.name).toBe('Наличные');
    expect(landing).toMatchObject({ amount: '+300,00', unit: 'USD', tone: 'income', note: 'за лендинг' });
    expect(landing.account.name).toBe('Доллары');
    expect(landing.date.label).toBe('Вчера, 13 окт');
  });

  it('name what each control changes', () => {
    const [coffee, taxi] = reviewModel(board(), CONTEXT).items;

    expect(coffee.category.aria).toBe('Категория: Кафе, не уверен — проверьте. Изменить');
    expect(taxi.category.aria).toBe('Категория: Транспорт. Изменить');
    expect(taxi.account.aria).toBe('Счёт: Наличные. Изменить');
    expect(taxi.date.aria).toBe('Дата: Сегодня. Изменить');
    expect(coffee.removeAria).toBe(`Убрать: Кафе, ${MINUS}25${NBSP}000 сум`);
  });

  it('take the category by id, and by name from a server that does not send the id', () => {
    const old = { ...BOARD, transactions: [captured({ id: 'a', amount: 25000, category: 'Кафе' })] };

    expect(reviewSessionFrom(old, CATEGORIES).items[0]).toMatchObject({ categoryId: 'c-cafe', amountMinor: 2_500_000, currency: 'UZS' });
  });
});

describe('the AI’s guess of a category', () => {
  it('is «Кафе ?» on a dashed chip until it is checked', () => {
    const [coffee] = reviewModel(board(), CONTEXT).items;

    expect(coffee.category).toMatchObject({ name: 'Кафе', color: 'rose', guessed: true });
  });

  it('is offered in the picker with the guess marked, among the categories of the record’s type', () => {
    const choices = categoryChoices(board(), 'a', CONTEXT);

    expect(choices.title).toBe('Категория расхода');
    expect(choices.categories.map((item) => item.name)).toEqual(['Продукты', 'Кафе', 'Транспорт', 'Другое']);
    expect(choices).toMatchObject({ selectedId: 'c-cafe', guessedId: 'c-cafe' });
    expect(categoryChoices(board(), 'c', CONTEXT)).toMatchObject({ title: 'Категория дохода', guessedId: null });
  });

  it('is confirmed by pressing the same category', () => {
    const { session, patch } = chooseCategory(board(), 'a', 'c-cafe');

    expect(reviewModel(session, CONTEXT).items[0].category.guessed).toBe(false);
    expect(reviewModel(session, CONTEXT).summary).toBe('3 операции');
    expect(patch).toEqual({ categoryId: 'c-cafe' });
  });

  it('is changed by pressing another one', () => {
    const { session, patch } = chooseCategory(board(), 'a', 'c-gro');

    expect(reviewModel(session, CONTEXT).items[0].category).toMatchObject({ name: 'Продукты', color: 'peach', guessed: false });
    expect(patch).toEqual({ categoryId: 'c-gro' });
  });

  it('takes «?» off the record in the same patch when it was asked (#676)', () => {
    const asked = reviewSessionFrom(
      { ...BOARD, transactions: BOARD.transactions.map((record) => ({ ...record, needsReview: record.id !== 'c' })) },
      CATEGORIES
    );

    expect(chooseCategory(asked, 'a', 'c-gro').patch).toEqual({ categoryId: 'c-gro', needsReview: false });
    // The guess confirmed is an answer as well
    expect(chooseCategory(asked, 'a', 'c-cafe').patch).toEqual({ categoryId: 'c-cafe', needsReview: false });
    // Not a guess: the same category again answers nothing
    expect(chooseCategory(asked, 'b', 'c-tr').patch).toEqual({ categoryId: 'c-tr' });
    expect(chooseCategory(asked, 'b', 'c-gro').patch).toEqual({ categoryId: 'c-gro', needsReview: false });
    expect(chooseCategory(asked, 'c', 'c-sal').patch).toEqual({ categoryId: 'c-sal' });
  });
});

describe('a change the server refused', () => {
  const itemOf = (session: ReviewSession, id: string) => session.items.find((item) => item.id === id)!;

  it('goes back as it was', () => {
    const before = itemOf(board(), 'a');
    const changed = chooseCategory(board(), 'a', 'c-gro').session;

    expect(itemOf(revertChange(changed, before, itemOf(changed, 'a')), 'a')).toEqual(before);
  });

  it('takes back only its own fields: a later change of another field stays', () => {
    const before = itemOf(board(), 'a');
    const confirmed = chooseCategory(board(), 'a', 'c-cafe').session; // in flight
    const after = itemOf(confirmed, 'a');
    const moved = chooseAccount(confirmed, 'a', ACCOUNTS[0], CONTEXT.rateMinor).session; // taken by the server

    const item = itemOf(revertChange(moved, before, after), 'a');

    expect(item).toMatchObject({ categoryId: 'c-cafe', guessed: true, accountId: 'cash' });
  });

  it('does not undo a later change of the same field', () => {
    const before = itemOf(board(), 'b');
    const first = chooseDate(board(), 'b', addDays(TODAY, -2)).session;
    const after = itemOf(first, 'b');
    const second = chooseDate(first, 'b', addDays(TODAY, -5)).session;

    expect(itemOf(revertChange(second, before, after), 'b').date).toBe(addDays(TODAY, -5));
  });
});

/** #304: «кофе 25к, такси» writes the coffee; the taxi, named without an amount, is said under the phrase. */
describe('what the phrase named without an amount', () => {
  const coffeeAndTaxi = (): ReviewSession =>
    reviewSessionFrom(
      {
        ...BOARD,
        text: 'кофе 25к, такси',
        transactions: [BOARD.transactions[0]],
        withoutAmount: [{ description: 'такси', category: 'Транспорт', type: 'expense', date: TODAY }],
      },
      CATEGORIES
    );

  it('is kept with the records of the phrase', () => {
    expect(coffeeAndTaxi().withoutAmount).toEqual(['такси']);
    expect(board().withoutAmount).toEqual([]);
  });

  it('is said on the review screen', () => {
    expect(reviewModel(coffeeAndTaxi(), CONTEXT).withoutAmount).toBe(`Без суммы, не записал: такси — напишите с${NBSP}суммой`);
    expect(reviewModel(board(), CONTEXT).withoutAmount).toBeNull();
  });
});

/** #558: «кофе 25к, машина 1.2 млрд» writes the coffee; the car the server refused is said under the phrase with why. */
describe('what the server did not write', () => {
  const coffeeAndCar = (): ReviewSession =>
    reviewSessionFrom(
      {
        ...BOARD,
        text: 'кофе 25к, машина 1.2 млрд',
        transactions: [BOARD.transactions[0]],
        notWritten: [{ description: 'машина', reason: 'amount_too_large' }],
      },
      CATEGORIES
    );

  it('is kept with the records of the phrase', () => {
    expect(coffeeAndCar().notWritten).toEqual([{ description: 'машина', reason: 'amount_too_large' }]);
    expect(board().notWritten).toEqual([]);
  });

  it('is said on the review screen, a line per record', () => {
    expect(reviewModel(coffeeAndCar(), CONTEXT).notWritten).toEqual([
      `Не записал: машина — сумма больше 1${NBSP}000${NBSP}000${NBSP}000`,
    ]);
    expect(reviewModel(board(), CONTEXT).notWritten).toEqual([]);
  });
});

/**
 * #558: a press again after «Не дождался ответа» gets `repeated: true` with the records from the database. Since #440
 * it carries what was named without an amount or refused too, kept by the server; without them the screen says it
 * cannot know, as the iOS app's card does (`LastPhrase.lostDetails`).
 */
describe('a repeat after a lost answer', () => {
  const repeat = (overrides: Partial<QuickCaptureResult>): ReviewSession =>
    reviewSessionFrom(
      {
        ...BOARD,
        transactions: BOARD.transactions.map((record) => ({ ...record, accountName: undefined, assumptions: undefined })),
        repeated: true,
        ...overrides,
      },
      CATEGORIES
    );

  it('says the details of the first answer are lost', () => {
    expect(reviewModel(repeat({}), CONTEXT).footnote).toBe('Первый ответ потерялся — не знаю, всё ли из фразы записано');
  });

  it('says nothing when the answer is whole: a repeat that waited for the first request, or one with what was kept (#440)', () => {
    expect(reviewModel(board(), CONTEXT).footnote).toBeNull();
    expect(reviewModel(repeat({ withoutAmount: [{ description: 'такси', category: 'Транспорт', type: 'expense' }] }), CONTEXT).footnote).toBeNull();
    expect(reviewModel(repeat({ notWritten: [{ description: 'машина', reason: 'amount_too_large' }] }), CONTEXT).footnote).toBeNull();
    expect(reviewModel(repeat({ transactions: [{ ...BOARD.transactions[0], accountName: 'Карта' }] }), CONTEXT).footnote).toBeNull();
  });
});

describe('«"45" понял как 45 000 сум»', () => {
  const short = (): ReviewSession =>
    reviewSessionFrom(
      {
        ...BOARD,
        text: 'кофе 45',
        transactions: [
          captured({
            id: 'a', amount: 45000, amountMinor: 4_500_000, currency: 'UZS', categoryId: 'c-cafe', accountId: 'card', description: 'кофе',
            assumptions: [{ kind: 'thousands', written: '45', amount: 45000 }],
          }),
        ],
      },
      CATEGORIES
    );

  it('says how a bare number was read', () => {
    expect(reviewModel(short(), CONTEXT).items[0].thousands).toBe(`«45» понял как 45${NBSP}000${NBSP}сум`);
    expect(reviewModel(board(), CONTEXT).items[0].thousands).toBeNull();
  });
});

describe('the account and the date', () => {
  it('are offered from the visible accounts with their balances', () => {
    expect(accountChoices(CONTEXT)).toEqual([
      { id: 'cash', name: 'Наличные', balance: `1${NBSP}250${NBSP}000${NBSP}сум` },
      { id: 'card', name: 'Карта', balance: `3${NBSP}180${NBSP}000${NBSP}сум` },
      { id: 'usd', name: 'Доллары', balance: `420,00${NBSP}USD` },
    ]);
  });

  it('another account of the same currency moves the record there', () => {
    const { session, patch } = chooseAccount(board(), 'a', ACCOUNTS[0], CONTEXT.rateMinor);

    expect(reviewModel(session, CONTEXT).items[0].account.name).toBe('Наличные');
    expect(reviewModel(session, CONTEXT).items[0].conversion).toBeNull();
    expect(patch).toEqual({ accountId: 'cash', currency: 'UZS' });
  });

  it('an account of another currency keeps the number and offers to convert it (design-system)', () => {
    const moved = chooseAccount(board(), 'a', ACCOUNTS[2], CONTEXT.rateMinor);
    const item = reviewModel(moved.session, CONTEXT).items[0];

    expect(moved.patch).toEqual({ accountId: 'usd', currency: 'USD' });
    expect(item).toMatchObject({ amount: `${MINUS}25${NBSP}000,00`, unit: 'USD' });
    // 25 000 сум at 12 650 сум for $1
    expect(item.conversion).toEqual({ note: 'Валюта сменилась, число осталось прежним', label: `Пересчитать: 1,98${NBSP}USD` });

    const converted = applyConversion(moved.session, 'a');
    expect(converted?.patch).toEqual({ amountMinor: 198 });
    expect(reviewModel(converted!.session, CONTEXT).items[0]).toMatchObject({ amount: `${MINUS}1,98`, conversion: null });
  });

  it('back to the first currency, nothing is offered: the number is the one written', () => {
    const there = chooseAccount(board(), 'a', ACCOUNTS[2], CONTEXT.rateMinor).session;
    const back = chooseAccount(there, 'a', ACCOUNTS[1], CONTEXT.rateMinor).session;

    expect(reviewModel(back, CONTEXT).items[0]).toMatchObject({ amount: `${MINUS}25${NBSP}000`, unit: 'сум', conversion: null });
  });

  it('a date moves the record to that day', () => {
    const { session, patch } = chooseDate(board(), 'b', addDays(TODAY, -3));

    expect(reviewModel(session, CONTEXT).items[1].date.label).toBe('11 окт');
    expect(patch).toEqual({ date: addDays(TODAY, -3) });
  });
});

describe('a record taken out of the phrase', () => {
  it('leaves the screen and the count, and says «Убрано» with what it was', () => {
    const session = removeItem(board(), 'a');
    const model = reviewModel(session, CONTEXT);

    expect(model.items.map((item) => item.id)).toEqual(['b', 'c']);
    expect(model.summary).toBe('2 операции');
    expect(model.save.label).toBe('Сохранить 2 операции');
    expect(removedToast(board().items[0], CONTEXT)).toEqual({ title: 'Убрано', detail: `Кафе · ${MINUS}25${NBSP}000${NBSP}сум` });
  });

  it('comes back with «Отменить»', () => {
    expect(reviewModel(restoreItem(removeItem(board(), 'a'), 'a'), CONTEXT).items).toHaveLength(3);
  });

  it('when none is left there is nothing to save', () => {
    const empty = ['a', 'b', 'c'].reduce(removeItem, board());
    const model = reviewModel(empty, CONTEXT);

    expect(model.summary).toBe('Ничего не осталось');
    expect(model.save).toEqual({ label: 'Нечего сохранять', ready: false });
  });
});

describe('«Записано» after the check', () => {
  it('names one record as Toast.md does', () => {
    const one = ['b', 'c'].reduce(removeItem, board());

    expect(capturedToast(one, CONTEXT)).toEqual({ title: 'Записано', detail: `кофе · ${MINUS}25${NBSP}000${NBSP}сум · Карта` });
  });

  it('counts several and names their categories', () => {
    expect(text(capturedToast(board(), CONTEXT).detail)).toBe('3 операции · Кафе, Транспорт, Фриланс');
  });

  it('undoes the records still on the screen: the removed one is already gone', () => {
    expect(liveItems(removeItem(board(), 'b')).map((item) => item.id)).toEqual(['a', 'c']);
  });
});
