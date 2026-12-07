import { describe, expect, it } from 'vitest';
import { MINUS, NBSP } from '@/shared/lib/money';
import type { Account, AccountsOverview } from '@/entities/account';
import type { PeriodTotals } from '@/entities/transaction';
import { balanceAmountClass, balanceCardModel, spendShare } from './balanceCard';

/**
 * FT-111, #367, board «Главная» (docs/pastel/components/BalanceCard.md), UI/UX audit 2026-12: with two visible
 * accounts and more the total exactly as GET /api/accounts gives it large and the default account in a line under it
 * (as in iOS), the accounts it is made of, and one line — what share of the month's income is spent.
 */

function account(overrides: Partial<Account>): Account {
  return {
    id: Math.random().toString(36).slice(2),
    name: 'Карта',
    kind: 'card',
    currency: 'UZS',
    openingBalanceMinor: 0,
    openingDate: '2026-10-14',
    isHidden: false,
    sortOrder: 10,
    balanceMinor: 0,
    ...overrides,
  };
}

// The board after the first launch: 1 250 000 + 3 180 000 сум + 420,00 USD at 12 650 сум = 9 743 000 сум
const OVERVIEW: AccountsOverview = {
  accounts: [
    account({ id: 'cash', name: 'Наличные', kind: 'cash', balanceMinor: 125_000_000, sortOrder: 10 }),
    account({ id: 'card', name: 'Карта', balanceMinor: 318_000_000, sortOrder: 20 }),
    account({ id: 'usd', name: 'Доллары', kind: 'cash', currency: 'USD', balanceMinor: 42_000, sortOrder: 30 }),
    account({ id: 'old', name: 'Старая карта', balanceMinor: 99_900_000, isHidden: true, sortOrder: 40 }),
  ],
  totalMinor: 974_300_000,
  rate: { rateMinor: 1_265_000, source: 'cbu', date: '2026-10-14' },
  missingRate: false,
};

function totals(incomeMinor: number, expenseMinor: number): PeriodTotals {
  return {
    from: '2026-10-01',
    to: '2026-10-31',
    incomeMinor,
    expenseMinor,
    netMinor: incomeMinor - expenseMinor,
    recordCount: 0,
    needsReview: { count: 0, totalMinor: 0 },
    excludedMovementsMinor: 0,
    usdConverted: { income: false, expense: false },
    usd: { present: false, missingRate: false, rateMinor: null },
  };
}

describe('balance card', () => {
  it('shows the total of GET /api/accounts as it is large, under «Всего на N счетах»', () => {
    const model = balanceCardModel(OVERVIEW, 'card');

    expect(model.title).toBe('Всего на 3 счетах');
    expect(model.amount).toBe(`9${NBSP}743${NBSP}000`);
    expect(model.unit).toBe('сум');
    expect(balanceCardModel({ ...OVERVIEW, totalMinor: -12_000_000 }, 'card').amount).toBe(`${MINUS}120${NBSP}000`);
  });

  it('puts the default account in the line under the total', () => {
    expect(balanceCardModel(OVERVIEW, 'card').total).toEqual({
      label: 'Карта',
      value: `3${NBSP}180${NBSP}000`,
      spoken: `Карта: 3${NBSP}180${NBSP}000${NBSP}сум. Все счета`,
    });
  });

  it('falls back to the account the server writes a record to: the first visible one in сум', () => {
    // Not chosen, deleted, hidden, in dollars — the same rule as `defaultRecordAccount`
    for (const defaultAccountId of [null, 'gone', 'old', 'usd']) {
      expect(balanceCardModel(OVERVIEW, defaultAccountId).total).toMatchObject({ label: 'Наличные', value: `1${NBSP}250${NBSP}000` });
    }
  });

  it('shows one visible account large, under its name, even below zero', () => {
    expect(balanceCardModel({ ...OVERVIEW, accounts: [account({ id: 'card', balanceMinor: -12_000_000 })] }, 'card')).toMatchObject({
      title: 'Карта',
      amount: `${MINUS}120${NBSP}000`,
    });
  });

  it('declines «на N счетах»', () => {
    const label = (count: number) =>
      balanceCardModel({ ...OVERVIEW, accounts: Array.from({ length: count }, (_, index) => account({ id: String(index) })) }, null).title;

    expect(label(2)).toBe('Всего на 2 счетах');
    expect(label(5)).toBe('Всего на 5 счетах');
    expect(label(21)).toBe('Всего на 21 счёте');
  });

  it('has no line of the total with one visible account: the card shows only it', () => {
    const one: AccountsOverview = {
      ...OVERVIEW,
      accounts: [OVERVIEW.accounts[1], OVERVIEW.accounts[3]],
      totalMinor: 318_000_000,
    };
    const model = balanceCardModel(one, null);

    expect(model).toMatchObject({ title: 'Карта', amount: `3${NBSP}180${NBSP}000`, unit: 'сум', total: null });
  });

  it('lists the visible accounts, each in its own currency; hidden ones are not counted', () => {
    expect(balanceCardModel(OVERVIEW, 'card').accounts).toEqual([
      { id: 'cash', name: 'Наличные', value: `1${NBSP}250${NBSP}000${NBSP}сум` },
      { id: 'card', name: 'Карта', value: `3${NBSP}180${NBSP}000${NBSP}сум` },
      { id: 'usd', name: 'Доллары', value: `420,00${NBSP}USD` },
    ]);
  });

  it('shows the total in сум when no account is in сум, the first account in the line with its unit', () => {
    const dollars: AccountsOverview = {
      ...OVERVIEW,
      accounts: [
        account({ id: 'usd', name: 'Доллары', currency: 'USD', balanceMinor: 42_000 }),
        account({ id: 'usd2', name: 'Вклад', currency: 'USD', balanceMinor: 10_000 }),
      ],
      totalMinor: 657_800_000,
    };
    const model = balanceCardModel(dollars, null);

    expect(model).toMatchObject({ title: 'Всего на 2 счетах', amount: `6${NBSP}578${NBSP}000`, unit: 'сум' });
    expect(model.total).toMatchObject({ label: 'Доллары', value: `420,00${NBSP}USD` });
  });

  it('shows the total alone when there is no visible account', () => {
    const model = balanceCardModel({ ...OVERVIEW, accounts: [OVERVIEW.accounts[3]], totalMinor: 0 }, 'old');

    expect(model).toMatchObject({ title: 'Всего на счетах', amount: '0', unit: 'сум', total: null, accounts: [] });
  });

  it('says by the total when dollars are left out of it for lack of a rate', () => {
    const noRate: AccountsOverview = { ...OVERVIEW, totalMinor: 443_000_000, rate: null, missingRate: true };

    expect(balanceCardModel(OVERVIEW, 'card').missingRateNote).toBeNull();
    expect(balanceCardModel(noRate, 'card').missingRateNote).toBe('Доллары не вошли в итог: курса пока нет');
    // One visible account: no total is shown, so there is nothing to explain
    expect(
      balanceCardModel({ ...noRate, accounts: [OVERVIEW.accounts[2]], totalMinor: 0 }, null)
    ).toMatchObject({ title: 'Доллары', amount: '420,00', unit: 'USD', total: null, missingRateNote: null });
  });

  it('totals only dollar accounts in dollars without a rate: nothing is left out, so no «0 сум» and no note (#409)', () => {
    const dollars: AccountsOverview = {
      accounts: [OVERVIEW.accounts[2], account({ id: 'usd-card', name: 'Карта в долларах', currency: 'USD', balanceMinor: 125_050 })],
      totalMinor: 0,
      rate: null,
      missingRate: true,
    };

    expect(balanceCardModel(dollars, null)).toMatchObject({
      title: 'Всего на 2 счетах',
      amount: `1${NBSP}670,50`,
      unit: 'USD',
      // The same currency as the large amount, so without the unit
      total: { label: 'Доллары', value: '420,00', spoken: `Доллары: 420,00${NBSP}USD. Все счета` },
      missingRateNote: null,
    });
    // A hidden сум account changes nothing: it is not in the total either
    const withHidden = { ...dollars, accounts: [...dollars.accounts, OVERVIEW.accounts[3]] };
    expect(balanceCardModel(withHidden, null).amount).toBe(`1${NBSP}670,50`);
  });

  it('makes a long amount smaller instead of wrapping it', () => {
    expect(balanceAmountClass(`9${NBSP}743${NBSP}000`)).toBe('type-balance');
    expect(balanceAmountClass(`974${NBSP}300${NBSP}000`)).toBe('type-balance');
    expect(balanceAmountClass(`${MINUS}974${NBSP}300${NBSP}000`)).toBe('type-balance-sm');
    expect(balanceAmountClass(`${MINUS}974${NBSP}300${NBSP}000${NBSP}000`)).not.toMatch(/type-balance/);
  });

  // Measured at 390px (#409): the card's text is 318px wide; the amount, 8px and «сум» must fit in it
  it('keeps the amount and its unit inside the card at every length (#409)', () => {
    /** An amount of `count` nines grouped by three, as `formatMinor` writes it. */
    const nines = (count: number) => '9'.repeat(count).replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);

    // 46px: 11 signs with «сум» take 298px; a 12th sign (322px) does not fit
    expect(balanceAmountClass(nines(9))).toBe('type-balance');
    // 38px: 14 signs take 303px; 15 took 326px and pushed «сум» 6px into the padding
    expect(balanceAmountClass(nines(11))).toBe('type-balance-sm');
    expect(balanceAmountClass(nines(12))).toMatch(/text-\[30px\]/);
    // 30px: 18 signs take 307px; 19 take 323px
    expect(balanceAmountClass(`${MINUS}${nines(13)}`)).toMatch(/text-\[30px\]/);
    expect(balanceAmountClass(`${MINUS}${nines(14)}`)).toMatch(/text-\[26px\]/);
  });
});

describe('in dollars (FT-137, «Сум / USD»)', () => {
  const USD = { currency: 'USD' as const, rateMinor: 1_265_000 };

  it('shows the account at the rate in effect: 3 180 000 сум at 12 650 is 251,38 USD', () => {
    expect(balanceCardModel(OVERVIEW, 'card', USD).total).toEqual({
      label: 'Карта',
      value: '251,38',
      spoken: `Карта: 251,38${NBSP}USD. Все счета`,
    });
  });

  it('shows the total in USD as before: the board’s 9 743 000 сум at 12 650 is 770,20 USD', () => {
    expect(balanceCardModel(OVERVIEW, 'card', USD)).toMatchObject({ title: 'Всего на 3 счетах', amount: '770,20', unit: 'USD' });
  });

  it('keeps every account of the list in its own currency', () => {
    expect(balanceCardModel(OVERVIEW, 'card', USD).accounts).toEqual(balanceCardModel(OVERVIEW, 'card').accounts);
  });

  it('counts a dollar account as it is, without a round trip through сум', () => {
    // 420,00 USD at 12 850,37 is 5 397 155 сум after rounding; back at the same rate it must stay 420,00
    const dollarsOnly: AccountsOverview = {
      accounts: [
        account({ id: 'usd', name: 'Доллары', currency: 'USD', balanceMinor: 42_000 }),
        account({ id: 'usd2', name: 'Вклад', currency: 'USD', balanceMinor: 0 }),
      ],
      totalMinor: 539_715_500,
      rate: { rateMinor: 1_285_037, source: 'cbu', date: '2026-10-14' },
      missingRate: false,
    };

    expect(balanceCardModel(dollarsOnly, null, { currency: 'USD', rateMinor: 1_285_037 }).amount).toBe('420,00');
  });

  it('leaves the account and the total in сум when сум are shown', () => {
    const model = balanceCardModel(OVERVIEW, 'card', { currency: 'UZS', rateMinor: 1_265_000 });

    expect(model).toMatchObject({ amount: `9${NBSP}743${NBSP}000`, unit: 'сум' });
    expect(model.total?.value).toBe(`3${NBSP}180${NBSP}000`);
  });

  it('stays in сум without a rate', () => {
    const model = balanceCardModel(OVERVIEW, 'card', { currency: 'USD', rateMinor: null });

    expect(model).toMatchObject({ amount: `9${NBSP}743${NBSP}000`, unit: 'сум' });
    expect(model.total?.value).toBe(`3${NBSP}180${NBSP}000`);
  });
});

describe('the line under the balance', () => {
  it('says what share of the month’s income is spent, the bar filled as much', () => {
    // Board: income 16 295 000, expenses 7 684 400 → 47%
    expect(spendShare(totals(1_629_500_000, 768_440_000), 10)).toEqual({
      kind: 'share',
      lead: 'В октябре потрачено',
      percent: '47%',
      tail: 'дохода',
      barPercent: 47,
    });
  });

  it('names the share up to the whole income: exactly as much spent is 100%', () => {
    expect(spendShare(totals(100_000_000, 100_000_000), 5)).toEqual({
      kind: 'share',
      lead: 'В мае потрачено',
      percent: '100%',
      tail: 'дохода',
      barPercent: 100,
    });
  });

  it('says by how much the expenses are over the income instead of a share past 100% (#368), the bar full; without the month, so the line stays one (#412)', () => {
    expect(spendShare(totals(100_000_000, 130_000_000), 5)).toEqual({
      kind: 'over',
      lead: 'Расходы больше дохода на',
      amount: `300${NBSP}000${NBSP}сум`,
      barPercent: 100,
    });
  });

  it('compares the sums, not the rounded share: one сум over is already «больше»', () => {
    // 1 сум over 16 295 000 rounds to 100%
    expect(spendShare(totals(1_629_500_000, 1_629_500_100), 10)).toMatchObject({ kind: 'over', amount: `1${NBSP}сум` });
  });

  it('ten times the income is an amount too, not 1000%', () => {
    expect(spendShare(totals(125_000_000, 1_250_000_000), 11)).toMatchObject({
      kind: 'over',
      lead: 'Расходы больше дохода на',
      amount: `11${NBSP}250${NBSP}000${NBSP}сум`,
    });
  });

  it('in dollars the amount is the difference of the month tiles, at the rate in effect', () => {
    const inUsd = { currency: 'USD', rateMinor: 1_265_000 } as const;
    // The tiles: 1 000 000 сум is 79,05 USD, 1 300 000 сум is 102,77 USD
    expect(spendShare(totals(100_000_000, 130_000_000), 5, inUsd)).toMatchObject({ kind: 'over', amount: `23,72${NBSP}USD` });
    // The share does not depend on the currency
    expect(spendShare(totals(1_629_500_000, 768_440_000), 10, inUsd)).toMatchObject({ kind: 'share', percent: '47%' });
  });

  it('in dollars the amount is the difference of the tiles, not the difference converted (#413)', () => {
    // At 12 650 the tiles show 60 сум as 0,00 USD and 70 сум as 0,01 USD; the 10 сум between them alone is 0,00 USD
    expect(spendShare(totals(6_000, 7_000), 5, { currency: 'USD', rateMinor: 1_265_000 })).toMatchObject({
      kind: 'over',
      amount: `0,01${NBSP}USD`,
    });
  });

  it('never names a share past 100%, in dollars too, while the overspend rounds to zero (#413)', () => {
    // 100 сум of income and 150 сум of expenses are 0,01 USD each on the tiles: no difference to name
    expect(spendShare(totals(10_000, 15_000), 5, { currency: 'USD', rateMinor: 1_265_000 })).toEqual({
      kind: 'share',
      lead: 'В мае потрачено',
      percent: '100%',
      tail: 'дохода',
      barPercent: 100,
    });
  });

  it('in dollars the share is of the tiles too: 150 сум of income and 100 сум spent are 0,01 USD each, so 100% (#596)', () => {
    expect(spendShare(totals(15_000, 10_000), 5, { currency: 'USD', rateMinor: 1_265_000 })).toEqual({
      kind: 'share',
      lead: 'В мае потрачено',
      percent: '100%',
      tail: 'дохода',
      barPercent: 100,
    });
  });

  it('in dollars an income the tiles show as 0,00 USD, with no more spent, is no income to take a share of (#596)', () => {
    // 50 сум at 12 650 is less than half a cent
    expect(spendShare(totals(5_000, 5_000), 5, { currency: 'USD', rateMinor: 1_265_000 })).toEqual({
      kind: 'hint',
      text: 'Здесь появится, какую часть дохода вы потратили за месяц.',
    });
  });

  it('in сум the share is of whole сум, as the tiles show them (#596)', () => {
    // 1,40 сум of income and 1,00 сум spent are «1 сум» each
    expect(spendShare(totals(140, 100), 5)).toMatchObject({ kind: 'share', percent: '100%' });
  });

  it('without a rate dollars are not shown, so the amount stays in сум', () => {
    expect(spendShare(totals(100_000_000, 130_000_000), 5, { currency: 'USD', rateMinor: null })).toMatchObject({
      amount: `300${NBSP}000${NBSP}сум`,
    });
  });

  it('an amount that would be shown as zero stays a share', () => {
    // 40 tiyin over is «0 сум»; 10 сум over is less than a cent
    expect(spendShare(totals(100_000_000, 100_000_040), 5)).toMatchObject({ kind: 'share', percent: '100%', barPercent: 100 });
    expect(spendShare(totals(100_000_000, 100_001_000), 5, { currency: 'USD', rateMinor: 1_265_000 })).toMatchObject({
      kind: 'share',
      percent: '100%',
    });
  });

  it('explains the line while there is no income this month (after the first launch too)', () => {
    const hint = { kind: 'hint', text: 'Здесь появится, какую часть дохода вы потратили за месяц.' };
    expect(spendShare(totals(0, 0), 10)).toEqual(hint);
    expect(spendShare(totals(0, 5_000_000), 10)).toEqual(hint);
  });
});
