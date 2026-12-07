import { defaultRecordAccount, visibleAccounts, type Account, type AccountsOverview } from '@/entities/account';
import type { PeriodTotals } from '@/entities/transaction';
import { monthNameIn } from '@/shared/lib/dates';
import { CURRENCY_UNIT, formatMinor, uzsToUsdMinor, type Currency } from '@/shared/lib/money';
import { pluralWithCount } from '@/shared/lib/plural';
import { IN_UZS, shownCurrency, type DisplayMoney } from '@/features/display-currency';

export interface BalanceCardTotal {
  /** «Карта» — the default account, under the total of all accounts. */
  label: string;
  /** «9 743 000» — in the currency of the large amount, so without the unit; with it when they differ. */
  value: string;
  /** For a screen reader, always with the unit: «Карта: 9 743 000 сум. Все счета». */
  spoken: string;
}

export interface BalanceCardModel {
  /** «Всего на 3 счетах» with two visible accounts and more; one — its name; none — «Всего на счетах». */
  title: string;
  /**
   * The balance of the default account (#367): in сум as it is, in dollars at the rate in effect. A dollar
   * account stays in dollars. Without a visible account — the total.
   */
  amount: string;
  unit: string;
  /**
   * The line under the total: the default account (#367), which opens the accounts inside the card. Null with fewer
   * than two visible accounts: the card shows only the one.
   */
  total: BalanceCardTotal | null;
  /** Visible accounts, each in its own currency: «1 250 000 сум», «420,00 USD». */
  accounts: Array<{ id: string; name: string; value: string }>;
  /** Set when a dollar account is not in the shown total because there is no rate yet. */
  missingRateNote: string | null;
}

/**
 * The total in dollars: the visible dollar accounts as they are, the сум accounts at the rate — not the сум
 * total converted back, so dollars never take a round trip through whole сум.
 */
function totalInUsdMinor(accounts: readonly Account[], rateMinor: number): number {
  const sum = (currency: Currency) =>
    accounts.filter((account) => account.currency === currency).reduce((total, account) => total + account.balanceMinor, 0);
  return sum('USD') + uzsToUsdMinor(sum('UZS'), rateMinor);
}

interface Money {
  minor: number;
  currency: Currency;
}

/** The account's balance as the card shows it large: a сум account in the shown currency, a dollar one as it is. */
function accountMoney(account: Account, shown: Currency, rateMinor: number | null): Money {
  if (account.currency === 'UZS' && shown === 'USD') return { minor: uzsToUsdMinor(account.balanceMinor, rateMinor!), currency: 'USD' };
  return { minor: account.balanceMinor, currency: account.currency };
}

/**
 * The balance card of Home (docs/pastel/components/BalanceCard.md) from GET /api/accounts, in the currency
 * chosen with «Сум / USD» (FT-137). With two visible accounts and more the total is large — in сум `totalMinor` of
 * GET /api/accounts, in dollars the dollar accounts as they are and the сум ones at the rate — and under it the account
 * new records go to (#367): the `defaultAccountId` setting while that account is visible and in сум, else the first
 * visible one in сум — the one rule of `defaultRecordAccount`, as the server picks it. With one account it is large.
 * The accounts inside the card stay in their own currencies.
 */
export function balanceCardModel(
  overview: AccountsOverview,
  defaultAccountId: string | null,
  display: DisplayMoney = IN_UZS
): BalanceCardModel {
  const accounts = visibleAccounts(overview.accounts);
  const currency = shownCurrency(display);
  const totalMoney = cardTotal(overview, accounts, currency, display.rateMinor);
  const main = defaultRecordAccount(overview.accounts, defaultAccountId) ?? accounts[0] ?? null;
  const mainMoney = main ? accountMoney(main, currency, display.rateMinor) : totalMoney;
  // Two visible accounts and more: the total is large and the default account a line under it (UI/UX audit
  // 2026-12, as in iOS) — the large amount no longer changes with the account records go to
  const totalShown = accounts.length > 1;
  const label = `Всего на ${pluralWithCount(accounts.length, 'счёте', 'счетах', 'счетах')}`;
  const large = totalShown || !main ? totalMoney : mainMoney;

  return {
    title: totalShown ? label : main?.name ?? 'Всего на счетах',
    amount: formatMinor(large.minor, large.currency, { unit: false }),
    unit: CURRENCY_UNIT[large.currency],
    total:
      totalShown && main
        ? {
            label: main.name,
            value: formatMinor(mainMoney.minor, mainMoney.currency, { unit: mainMoney.currency !== large.currency }),
            spoken: `${main.name}: ${formatMinor(mainMoney.minor, mainMoney.currency)}. Все счета`,
          }
        : null,
    accounts: accounts.map((account) => ({
      id: account.id,
      name: account.name,
      value: formatMinor(account.balanceMinor, account.currency),
    })),
    // In dollars the dollar accounts are counted as they are, so nothing is left out
    missingRateNote: totalShown && totalMoney.currency === 'UZS' && overview.missingRate ? 'Доллары не вошли в итог: курса пока нет' : null,
  };
}

/**
 * The total under the large amount. In dollars — `totalInUsdMinor`; in сум — `totalMinor` of the server. Only
 * dollar accounts and no rate (#409): the server's сум total is 0 with every account left out of it, so the
 * card totals them in dollars as they are — nothing to convert, nothing left out.
 */
function cardTotal(overview: AccountsOverview, accounts: readonly Account[], currency: Currency, rateMinor: number | null): Money {
  if (currency === 'USD') return { minor: totalInUsdMinor(accounts, rateMinor!), currency };
  const dollarsOnly = overview.missingRate && accounts.every((account) => account.currency === 'USD');
  if (dollarsOnly) return { minor: accounts.reduce((total, account) => total + account.balanceMinor, 0), currency: 'USD' };
  return { minor: overview.totalMinor, currency };
}

/**
 * The large amount never wraps: a long one gets a smaller size — `balance` 46px, `balance-sm` 38px, 30px, 26px.
 * The amount, 8px and the unit fit in the card's 318px at 390px (measured, #409): at 46px up to 11 signs
 * («974 300 000», 298px), at 38px up to 14 (303px), at 30px up to 18 (307px). «USD» is 6px wider than «сум».
 */
export function balanceAmountClass(amount: string): string {
  if (amount.length <= 11) return 'type-balance';
  if (amount.length <= 14) return 'type-balance-sm';
  if (amount.length <= 18) return 'text-[30px] leading-[1.05] font-bold tracking-[-1px] tabular-nums';
  return 'text-[26px] leading-[1.05] font-bold tracking-[-0.8px] tabular-nums';
}

export type SpendShare =
  | { kind: 'share'; lead: string; percent: string; tail: string; barPercent: number }
  | { kind: 'over'; lead: string; amount: string; barPercent: number }
  | { kind: 'hint'; text: string };

/**
 * A month sum as the month tiles show it, in minor units of the shown currency: in dollars — at the rate, to
 * the cent; in сум — to the whole сум. The share and the overspend are taken of these, so the line under the
 * balance never says what the tiles below it do not (#413, #596).
 */
function tileMinor(uzsMinor: number, currency: Currency, rateMinor: number | null): number {
  if (currency === 'USD') return uzsToUsdMinor(uzsMinor, rateMinor!);
  return Math.round(uzsMinor / 100) * 100;
}

/**
 * The one line under the balance (design-system «Выводы вместо голых цифр»), with a bar. Everything is
 * compared as the month tiles show it, in the currency of «Сум / USD» (`tileMinor`, #596):
 * - expenses up to the income — «В октябре потрачено 47% дохода», the bar filled as much; the same sums on
 *   the tiles are 100%, never more (#413);
 * - expenses over the income (#368) — «Расходы больше дохода на 1 250 000 сум», the bar full: a share of
 *   299% or 1000% says nothing. The month is not named (#412): it is on the tiles below, and with it the
 *   line took two at 390px and Home moved down after its skeleton;
 * - no income this month — there is no share to name, so the line says what will appear here, as on the
 *   board after the first launch; so too an income the tiles show as zero with no more spent.
 */
export function spendShare(totals: PeriodTotals, month: number, display: DisplayMoney = IN_UZS): SpendShare {
  const currency = shownCurrency(display);
  const income = tileMinor(totals.incomeMinor, currency, display.rateMinor);
  const expense = tileMinor(totals.expenseMinor, currency, display.rateMinor);
  const hint: SpendShare = { kind: 'hint', text: 'Здесь появится, какую часть дохода вы потратили за месяц.' };
  if (totals.incomeMinor <= 0) return hint;
  if (expense > income) {
    return { kind: 'over', lead: 'Расходы больше дохода на', amount: formatMinor(expense - income, currency), barPercent: 100 };
  }
  // An income the tiles show as zero, with nothing spent over it: no share to take
  if (income <= 0) return hint;
  const percent = Math.round((expense * 100) / income);
  return {
    kind: 'share',
    lead: `В ${monthNameIn(month)} потрачено`,
    percent: `${percent}%`,
    tail: 'дохода',
    barPercent: Math.max(0, percent),
  };
}
