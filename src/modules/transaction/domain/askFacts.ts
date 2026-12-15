import { Transaction } from './transactionEntity';
import { PeriodTotals, countsAs, summarizePeriod, countedMinorOf } from './periodTotals';
import { MINOR_PER_MAJOR } from '../../../shared/domain/money/money';
import { addDaysToDateOnly } from '../../../shared/domain/dates/dateOnly';
import { AskAccount, buildPaydayFacts } from './paydayFacts';

/** «Спросить Kapelka» (roadmap №9): a question is at most this many characters. */
export const QUESTION_LIMIT = 300;
/** Months the facts cover: this one and the five before it. */
export const ASK_MONTHS = 6;
/** Days the merchants are counted over. */
export const ASK_MERCHANT_DAYS = 90;

const TOP_CATEGORIES = 6;
const TOP_MERCHANTS = 10;

/** The question as it is asked: trimmed, one line of spaces; null when empty or longer than the limit. */
export function cleanQuestion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const question = value.replace(/\s+/g, ' ').trim();
  return question && question.length <= QUESTION_LIMIT ? question : null;
}

/** The first day of the month `back` months before the month of `today` (YYYY-MM-DD). */
export function monthStart(today: string, back: number): string {
  const [year, month] = today.split('-').map(Number);
  const index = year * 12 + (month - 1) - back;
  const y = Math.floor(index / 12);
  const m = index - y * 12 + 1;
  return `${y}-${String(m).padStart(2, '0')}-01`;
}

/** Whole сум of minor units, grouped by spaces: 1 234 567. */
function sum(minor: number): string {
  return String(Math.round(minor / MINOR_PER_MAJOR)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function monthLine(month: string, totals: PeriodTotals, throughDay: string | null): string {
  const head = throughDay ? `${month} (по ${throughDay})` : month;
  const categories = totals.categories
    .slice(0, TOP_CATEGORIES)
    .map(entry => `${entry.category} ${sum(entry.amountMinor)}`)
    .join(', ');
  return `${head}: расходы ${sum(totals.expenseMinor)} сум, доходы ${sum(totals.incomeMinor)} сум, записей ${totals.recordCount}` +
    (categories ? `; по категориям: ${categories}` : '');
}

/**
 * What the model may answer from: monthly totals by the one rule of every total (FT-103), the largest categories of
 * each month and the merchants of the last 90 days. Amounts are whole сум; dollars are converted at the rate, or left
 * out without one. With the accounts (#978) also the balances, the salaries and what can be put aside until the next
 * one (`buildPaydayFacts`). Nothing else of the records leaves the server — no notes, no phrases.
 */
export function buildAskFacts(input: {
  records: Transaction[];
  today: string;
  usdRateMinor: number | null;
  accounts?: AskAccount[];
}): string {
  const { records, today, usdRateMinor, accounts } = input;
  const lines = [`Сегодня ${today}. Суммы — в сумах.`];

  for (let back = ASK_MONTHS - 1; back >= 0; back--) {
    const month = monthStart(today, back).slice(0, 7);
    const ofMonth = records.filter(record => record.date.slice(0, 7) === month);
    if (ofMonth.length === 0) continue;
    const totals = summarizePeriod(ofMonth, { usdRateMinor });
    lines.push(monthLine(month, totals, back === 0 ? today.slice(8, 10) : null));
  }

  const since = addDaysToDateOnly(today, -(ASK_MERCHANT_DAYS - 1));
  const merchants = new Map<string, { amountMinor: number; count: number }>();
  for (const record of records) {
    const merchant = record.merchant?.trim();
    if (!merchant || record.date.slice(0, 10) < since || countsAs(record) !== 'expense') continue;
    const amount = countedMinorOf(record, usdRateMinor);
    if (amount === null) continue;
    const entry = merchants.get(merchant) ?? { amountMinor: 0, count: 0 };
    entry.amountMinor += amount;
    entry.count += 1;
    merchants.set(merchant, entry);
  }
  const top = [...merchants.entries()].sort((a, b) => b[1].amountMinor - a[1].amountMinor).slice(0, TOP_MERCHANTS);
  if (top.length > 0) {
    lines.push(`Магазины за ${ASK_MERCHANT_DAYS} дней: ` + top.map(([name, entry]) => `${name} ${sum(entry.amountMinor)} (${entry.count} раз)`).join(', '));
  }
  if (usdRateMinor === null && records.some(record => record.currency === 'USD')) {
    lines.push('Записи в долларах не посчитаны: нет курса.');
  }
  if (accounts) lines.push(...buildPaydayFacts({ records, accounts, today, usdRateMinor }));
  return lines.join('\n');
}
