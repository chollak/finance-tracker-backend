import { Transaction } from './transactionEntity';
import { countedMinorOf, countsAs } from './periodTotals';
import { findRegularPayments, regularKeyOf } from './regularPayments';
import { convertUsdToUzsMinor, MINOR_PER_MAJOR } from '../../../shared/domain/money/money';
import { addDaysToDateOnly } from '../../../shared/domain/dates/dateOnly';

/**
 * «Сколько можно положить на вклад до зарплаты» (#978): what «Спросить Kapelka» knows of the money now and of the next
 * pay — the balances of the visible accounts, the salaries of the records, the spending a day and the regular payments
 * expected before the next salary — and the sum counted from them, so the model does not count it itself.
 */
export interface AskAccount {
  id: string;
  name: string;
  currency: string;
  /** Minor units of the account's currency. */
  balanceMinor: number;
  /** The balance in сум; dollars at the rate, null without one. */
  uzsMinor: number | null;
  /** The account of a savings goal («Цели»): money put aside, as one named a deposit or a piggy bank. */
  goal: boolean;
}

/** Money put aside, not spent from: the account of a goal, or one named a deposit or a piggy bank. */
export function isPutAside(account: AskAccount): boolean {
  return account.goal || isSavingsAccountName(account.name);
}

/** Days the spending a day is counted over. */
export const ASK_SPENDING_DAYS = 90;
/** Days counted ahead when no salary is found in the records. */
export const NO_PAYDAY_DAYS = 30;
/** Two salaries come at least this many days apart: an advance and a salary in one month are two. */
export const PAYDAY_MIN_GAP_DAYS = 7;
/** Salaries of this many last days give the days of the month the next one is expected on. */
const PAYDAY_RECENT_DAYS = 92;
/** Part of the expected spending kept on top of it. */
export const SPENDING_RESERVE_PERCENT = 20;
/** What can be put aside is rounded down to this many сум. */
const SAVE_STEP_MINOR = 100_000 * MINOR_PER_MAJOR;

function key(text: string): string {
  return text.trim().toLocaleLowerCase('ru-RU').replace(/ё/g, 'е');
}

/** A category or an account of the salary: «Зарплата», «ЗП», «Аванс», «Оклад». */
export function isSalaryName(name: string | undefined | null): boolean {
  if (!name) return false;
  const text = key(name);
  return /зарплат|оклад|аванс|salary/.test(text) || /(^|[^\p{L}])зп([^\p{L}]|$)/u.test(text);
}

/** An account of money put aside by its name: «Вклад TBC», «Депозит», «Копилка», «Накопления». */
export function isSavingsAccountName(name: string): boolean {
  return /вклад|депозит|копил|накоп|сбереж|deposit|saving/.test(key(name));
}

function dayNumber(day: string): number {
  const [year, month, date] = day.slice(0, 10).split('-').map(Number);
  return Math.round(Date.UTC(year, month - 1, date) / 86_400_000);
}

/** The day `date` of the month `ahead` months after the month of `day`; the 31st of a short month is its last day. */
function dayOfMonth(day: string, ahead: number, date: number): string {
  const [year, month] = day.split('-').map(Number);
  const index = year * 12 + (month - 1) + ahead;
  const y = Math.floor(index / 12);
  const m = index - y * 12 + 1;
  const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(Math.min(date, length)).padStart(2, '0')}`;
}

/** Whole сум of minor units, grouped by spaces: 1 234 567, −5 000. */
function sum(minor: number): string {
  const whole = Math.round(minor / MINOR_PER_MAJOR);
  const text = String(Math.abs(whole)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return whole < 0 ? `−${text}` : text;
}

export interface Payday {
  day: string;
  amountMinor: number;
}

/**
 * The salaries among the records, a day each, oldest first: income in a salary category, or income on a salary account
 * («ЗП», the card the salary comes to). Dollars without a rate are left out.
 */
export function findPaydays(records: Transaction[], accounts: AskAccount[], usdRateMinor: number | null): Payday[] {
  const salaryAccounts = new Set(accounts.filter(account => isSalaryName(account.name)).map(account => account.id));
  const byDay = new Map<string, number>();
  for (const record of records) {
    if (countsAs(record) !== 'income') continue;
    if (!isSalaryName(record.category) && !(record.accountId && salaryAccounts.has(record.accountId))) continue;
    const amount = countedMinorOf(record, usdRateMinor);
    if (amount === null) continue;
    const day = record.date.slice(0, 10);
    byDay.set(day, (byDay.get(day) ?? 0) + amount);
  }
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, amountMinor]) => ({ day, amountMinor }));
}

/**
 * The day the next salary is expected: the nearest day after today on one of the days of the month the salaries of the
 * last three months came on, at least a week after the last one — so the advance on the 13th and the salary on the
 * 30th are both expected, and a salary come early is not expected again two days later. Null without salaries.
 */
export function nextPayday(paydays: Payday[], today: string): string | null {
  if (paydays.length === 0) return null;
  const last = paydays[paydays.length - 1].day;
  const recentFrom = addDaysToDateOnly(last, -PAYDAY_RECENT_DAYS);
  const dates = new Set(paydays.filter(payday => payday.day >= recentFrom).map(payday => Number(payday.day.slice(8, 10))));
  let next: string | null = null;
  for (const date of dates) {
    for (let ahead = 0; ahead <= 2; ahead++) {
      const day = dayOfMonth(today, ahead, date);
      if (day <= today || dayNumber(day) - dayNumber(last) < PAYDAY_MIN_GAP_DAYS) continue;
      if (next === null || day < next) next = day;
      break;
    }
  }
  return next;
}

/** A balance as the person reads it: сум, or dollars with their сум. */
function balanceText(account: AskAccount): string {
  if (account.currency === 'UZS') return `${account.name} ${sum(account.balanceMinor)} сум`;
  const dollars = `${account.name} ${(account.balanceMinor / 100).toFixed(2).replace(/\.00$/, '')} $`;
  return account.uzsMinor === null ? `${dollars} (нет курса)` : `${dollars} (≈ ${sum(account.uzsMinor)} сум)`;
}

/**
 * The lines of the facts about the money now and until the next salary. The sum that can be put aside is counted
 * here: the сум of the accounts not put aside, less the spending expected until the next salary — the usual spending
 * a day without the regular payments, for each day left, and the regular payments expected before it — less a reserve
 * of `SPENDING_RESERVE_PERCENT` of that spending, rounded down to 100 000 сум.
 */
export function buildPaydayFacts(input: {
  records: Transaction[];
  accounts: AskAccount[];
  today: string;
  usdRateMinor: number | null;
}): string[] {
  const { records, accounts, today, usdRateMinor } = input;
  const lines: string[] = [];

  const spendable = accounts.filter(account => !isPutAside(account));
  const putAside = accounts.filter(isPutAside);
  if (spendable.length > 0) lines.push(`Остатки счетов сейчас: ${spendable.map(balanceText).join('; ')}.`);
  if (putAside.length > 0) {
    lines.push(`Уже отложено (вклад, копилка — не для трат): ${putAside.map(balanceText).join('; ')}.`);
  }

  const paydays = findPaydays(records, accounts, usdRateMinor);
  const payday = nextPayday(paydays, today);
  if (paydays.length > 0) {
    lines.push(`Зарплаты (доходы «Зарплата» и на счёт зарплаты): ${paydays.slice(-6).map(p => `${p.day} ${sum(p.amountMinor)}`).join(', ')}.`);
  }
  const daysLeft = payday ? dayNumber(payday) - dayNumber(today) : NO_PAYDAY_DAYS;
  lines.push(payday
    ? `Следующая зарплата ожидается около ${payday} (через ${daysLeft} дн.).`
    : `Зарплата в записях не найдена: до следующего дохода считаю ${NO_PAYDAY_DAYS} дн.`);

  const horizon = payday ?? addDaysToDateOnly(today, NO_PAYDAY_DAYS);
  const regular = findRegularPayments(records, today);
  const regularKeys = new Set(regular.map(payment => payment.id));
  const firstDay = records.reduce((first, record) => (record.date.slice(0, 10) < first ? record.date.slice(0, 10) : first), today);
  const since = [addDaysToDateOnly(today, -(ASK_SPENDING_DAYS - 1)), firstDay].sort().pop()!;
  const spanDays = dayNumber(today) - dayNumber(since) + 1;
  let usualMinor = 0;
  for (const record of records) {
    if (record.date.slice(0, 10) < since || countsAs(record) !== 'expense') continue;
    const groupKey = regularKeyOf(record);
    if (groupKey && regularKeys.has(groupKey)) continue;
    usualMinor += countedMinorOf(record, usdRateMinor) ?? 0;
  }
  const perDayMinor = Math.max(0, Math.round(usualMinor / spanDays));
  lines.push(`Обычные траты (без регулярных платежей) за последние ${spanDays} дн.: в среднем ${sum(perDayMinor)} сум в день.`);

  const due = regular
    .filter(payment => payment.nextDay < horizon)
    .map(payment => ({
      ...payment,
      uzsMinor: payment.currency === 'USD'
        ? (usdRateMinor === null ? null : convertUsdToUzsMinor(payment.amountMinor, usdRateMinor))
        : payment.amountMinor,
    }));
  const dueMinor = due.reduce((total, payment) => total + (payment.uzsMinor ?? 0), 0);
  lines.push(due.length > 0
    ? `Регулярные платежи до ${horizon}: ${due.map(p => `${p.name} ${p.uzsMinor === null ? 'в долларах, нет курса' : sum(p.uzsMinor)} (${p.nextDay})`).join(', ')}; итого ${sum(dueMinor)} сум.`
    : `Регулярных платежей до ${horizon} не ожидается.`);

  const uzsSpendable = spendable.filter(account => account.currency === 'UZS');
  if (uzsSpendable.length === 0) return lines;
  const freeMinor = uzsSpendable.reduce((total, account) => total + account.balanceMinor, 0);
  const expectedMinor = perDayMinor * daysLeft + dueMinor;
  const reserveMinor = Math.round((expectedMinor * SPENDING_RESERVE_PERCENT) / 100);
  const leftMinor = freeMinor - expectedMinor - reserveMinor;
  const canSaveMinor = leftMinor > 0 ? Math.floor(leftMinor / SAVE_STEP_MINOR) * SAVE_STEP_MINOR : 0;
  lines.push(
    `Расчёт «сколько можно отложить до ${horizon}»: на счетах в сумах (без отложенного) ${sum(freeMinor)} − траты до ${horizon} ≈ ` +
    `${sum(expectedMinor)} (${sum(perDayMinor)} × ${daysLeft} дн. + регулярные ${sum(dueMinor)}) − запас ${SPENDING_RESERVE_PERCENT}% ` +
    `${sum(reserveMinor)} = ${sum(leftMinor)}; ` +
    (canSaveMinor > 0 ? `можно отложить ${sum(canSaveMinor)} сум.` : 'отложить сейчас нечего без риска снимать до зарплаты.')
  );
  return lines;
}
