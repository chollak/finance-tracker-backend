import { Transaction } from './transactionEntity';
import { countsAsRealExpense, normalizeSemanticType } from './transactionSemanticType';
import { addDaysToDateOnly } from '../../../shared/domain/dates/dateOnly';
import { minorOf } from '../../../shared/domain/money/money';

/**
 * A payment that comes back every month (#719, #789): a subscription, the rent, the internet, a loan. The same rule as
 * the iOS app's `RegularPayments.find`: the same merchant (or note), in the same currency, in at least three different
 * months, about once a month, at about the same amount, and seen in the last ~45 days. Nothing is asked of the user.
 */
export interface RegularPayment {
  /** The merchant or the note it is grouped by, folded, with the currency. */
  id: string;
  /** As the last record wrote it. */
  name: string;
  categoryId?: string;
  category?: string;
  categoryColor?: string;
  currency: string;
  /** The usual amount: the median. */
  amountMinor: number;
  months: number;
  /** YYYY-MM-DD of the last payment and of the next one expected (a month after it). */
  lastDay: string;
  nextDay: string;
}

/** Months a payment must be seen in. */
export const REGULAR_MIN_MONTHS = 3;
/** The last payment no longer than this ago: one stopped is not listed. */
export const REGULAR_ACTIVE_DAYS = 45;
/** How far back the history is read. */
export const REGULAR_LOOKBACK_DAYS = 400;
/** Days ahead «Скоро» looks. */
export const SOON_DAYS = 7;

function dayNumber(day: string): number {
  const [year, month, date] = day.slice(0, 10).split('-').map(Number);
  return Math.round(Date.UTC(year, month - 1, date) / 86_400_000);
}

function labelOf(record: Transaction): string {
  const merchant = (record.merchant ?? '').trim();
  return merchant || (record.description ?? '').trim();
}

function fold(text: string): string {
  return text.toLowerCase().split(/\s+/).filter(Boolean).join(' ');
}

/** The group a record of a regular payment falls in — the `id` of its `RegularPayment`; null without a merchant or note. */
export function regularKeyOf(record: Transaction): string | null {
  const label = labelOf(record);
  return label ? `${fold(label)}|${record.currency ?? 'UZS'}` : null;
}

/** The same day a month later; the 31st of a short month becomes its last day. */
export function monthLater(day: string): string {
  const [year, month, date] = day.slice(0, 10).split('-').map(Number);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const length = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-${String(Math.min(date, length)).padStart(2, '0')}`;
}

/** The first day `findRegularPayments` needs records from. */
export function regularLookbackStart(today: string): string {
  return addDaysToDateOnly(today, -REGULAR_LOOKBACK_DAYS);
}

/** The regular payments among the records, the next one first. */
export function findRegularPayments(records: Transaction[], today: string): RegularPayment[] {
  const todayNumber = dayNumber(today);
  const groups = new Map<string, Transaction[]>();
  for (const record of records) {
    if (record.isArchived || record.deletedAt || record.isDebtRelated) continue;
    if (!countsAsRealExpense(normalizeSemanticType(record.semanticType, record.type))) continue;
    const amount = minorOf(record);
    if (!(amount > 0) || todayNumber - dayNumber(record.date) > REGULAR_LOOKBACK_DAYS) continue;
    const key = regularKeyOf(record);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(record);
    groups.set(key, list);
  }

  const found: RegularPayment[] = [];
  for (const [key, list] of groups) {
    const sorted = [...list].sort((a, b) => a.date.slice(0, 10).localeCompare(b.date.slice(0, 10)));
    const months = new Set(sorted.map((record) => record.date.slice(0, 7))).size;
    const last = sorted[sorted.length - 1];
    // About once a month: daily things — the metro, coffee — are not «regular payments»
    if (months < REGULAR_MIN_MONTHS || sorted.length > months * 2) continue;
    if (todayNumber - dayNumber(last.date) > REGULAR_ACTIVE_DAYS) continue;
    const amounts = sorted.map(minorOf).sort((a, b) => a - b);
    const median = amounts[Math.floor(amounts.length / 2)];
    const near = amounts.filter((amount) => Math.abs(amount - median) * 5 <= median).length;
    if (near * 10 < amounts.length * 6) continue;
    const lastDay = last.date.slice(0, 10);
    found.push({
      id: key,
      name: labelOf(last),
      categoryId: last.categoryId,
      category: last.category,
      categoryColor: last.categoryColor,
      currency: last.currency ?? 'UZS',
      amountMinor: median,
      months,
      lastDay,
      nextDay: monthLater(lastDay),
    });
  }
  return found.sort((a, b) => a.nextDay.localeCompare(b.nextDay) || a.name.localeCompare(b.name));
}

/** A payment expected soon, with how many days ahead (0 — today). */
export interface SoonPayment extends RegularPayment {
  daysAhead: number;
}

/** «Скоро» (#789, as iOS `RegularSoon`): the payments expected from today to `SOON_DAYS` ahead, the nearest first. */
export function soonPayments(payments: RegularPayment[], today: string): SoonPayment[] {
  const todayNumber = dayNumber(today);
  return payments
    .map((payment) => ({ ...payment, daysAhead: dayNumber(payment.nextDay) - todayNumber }))
    .filter((payment) => payment.daysAhead >= 0 && payment.daysAhead <= SOON_DAYS);
}
