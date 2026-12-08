import { isValidDateOnly } from '../../../shared/domain/dates/dateOnly';
import { readWrittenNumber, writtenNumbersIn } from './writtenNumber';
import { DOLLAR_UNIT, magnitudeFactor, SUM_UNIT } from './textAmounts';

export type AnswerCurrency = 'UZS' | 'USD';

/** The amount and currency of an item of the AI's answer (#300, #506). */
export interface AiAnswerMoney {
  /** Zero when the answer names none: the item has no amount. */
  amount: number;
  currency: AnswerCurrency;
  /** The amount was no one number, or its unit says another currency than the answer: to check. */
  doubtful: boolean;
}

interface ReadAmount {
  amount: number;
  currency?: AnswerCurrency;
  doubtful: boolean;
}

// A minus of any kind — the hyphen, «−» (U+2212), «–» (U+2013) — or a plus, before the amount
const SIGN = /^([-−–+])\s*/u;
// Digits with the spaces, points and commas that group or split them: «25 000», «150,000», «28 000,00»
const PLAIN_NUMBER = /^\d[\d\s.,]*$/;
const MAGNITUDE_WORD = String.raw`(?:млрд|миллиард\p{L}*|mlrd|млн|миллион\p{L}*|mln|тысяч\p{L}*|тыщ\p{L}*|тыс\.?|ming|к|k)`;
// One number with a magnitude word or a unit of the capture path's dictionary (#520): «25к», «25 тыс.», «1,5 млн»,
// «25000 сумов», «60$», «$60», «USD 60», «60 баксов» — not «60 долларовый» (#514)
const AMOUNT_WITH_UNITS = new RegExp(
  String.raw`^(\$|usd)?\s*(\d[\d\s.,]*?)\s*(${MAGNITUDE_WORD})?\s*(?:(${DOLLAR_UNIT})|(${SUM_UNIT}))?$`,
  'iu'
);

/** One number as the phrase writes it, or null: «25000 300» is two (FT-205), «1.234.5» none. */
function oneNumber(token: string, beforeMagnitude = false): number | null {
  return writtenNumbersIn(token).length === 1 ? readWrittenNumber(token, { beforeMagnitude }) : null;
}

/** «25к», «1,5 млн», «60$», «60 USD», «25000 сум» — read as the answer to «Сколько?» reads them; null for anything else. */
function amountWithUnits(text: string): Omit<ReadAmount, 'doubtful'> | null {
  const match = AMOUNT_WITH_UNITS.exec(text);
  if (!match) return null;
  const [, dollarBefore, number, magnitude, dollarAfter, sumWord] = match;
  const dollars = Boolean(dollarBefore || dollarAfter);
  if (dollars && sumWord) return null;
  const value = oneNumber(number, Boolean(magnitude));
  if (value === null) return null;
  // Cents at most: 1.1 × 1000 is 1100.0000000000002 in floating point
  const amount = magnitude ? Math.round(value * magnitudeFactor(magnitude) * 100) / 100 : value;
  if (dollars) return { amount, currency: 'USD' };
  return sumWord ? { amount, currency: 'UZS' } : { amount };
}

/** A string that is no one amount: its largest number, to check («2 по 15000» is 15 000); none — zero. */
function largestNumberOf(text: string): ReadAmount {
  const values = writtenNumbersIn(text)
    .map(({ token }) => readWrittenNumber(token.replace(SIGN, '')))
    .filter((value): value is number => value !== null && value > 0);
  return values.length > 0 ? { amount: Math.max(...values), doubtful: true } : { amount: 0, doubtful: false };
}

/**
 * The amount of an item of the AI's answer (#300, #506). A number is taken as is. A string that is a plain number is
 * read as the phrase writes numbers: «25 000» is 25 000, «150,000» 150 000, «25.000» 25 000 (FT-205) — `parseFloat`
 * read them as 25 and 150. A string with «к», «тыс», «млн», «$» or «сум» is read as a phrase writes them: «25к» is
 * 25 000, «60$» 60 dollars — `parseFloat` read «25к» as 25. Any other string is its largest number, to check. A minus
 * of any kind is a minus.
 */
function readAmount(raw: unknown): ReadAmount {
  if (typeof raw === 'number') return { amount: Number.isFinite(raw) ? raw : 0, doubtful: false };
  if (typeof raw !== 'string') return { amount: 0, doubtful: false };
  const text = raw.trim();
  const sign = SIGN.exec(text)?.[1];
  const factor = sign && sign !== '+' ? -1 : 1;
  const unsigned = text.replace(SIGN, '');
  const plain = PLAIN_NUMBER.test(unsigned) ? oneNumber(unsigned) : null;
  if (plain !== null) return { amount: factor * plain, doubtful: false };
  const withUnits = amountWithUnits(unsigned);
  if (withUnits) return { ...withUnits, amount: factor * withUnits.amount, doubtful: false };
  return largestNumberOf(text);
}

/**
 * The amount and currency of an item of the AI's answer (#506): its amount (`readAmount`) in the currency its unit
 * says, else in the answer's. A unit that says another currency than the answer is to check.
 */
export function aiAnswerMoney(rawAmount: unknown, rawCurrency: unknown): AiAnswerMoney {
  const read = readAmount(rawAmount);
  // Only a string names a currency: an object the model answered with is no currency, not «[OBJECT OBJECT]»
  const answered = (typeof rawCurrency === 'string' ? rawCurrency : '').trim().toUpperCase();
  const clash = read.currency !== undefined && answered !== '' && answered !== read.currency;
  return {
    amount: read.amount,
    currency: read.currency ?? (answered === 'USD' ? 'USD' : 'UZS'),
    doubtful: read.amount !== 0 && (read.doubtful || clash),
  };
}

/**
 * The type of an item of the AI's answer (#300, #506): «income» and «expense» in any case and with any spaces are
 * themselves; anything else — «transfer», «debt», none — is returned as the AI sent it, for `checkAiAnswer` to write
 * as an expense to check. Made an expense here, it would reach the check as a plain expense.
 */
export function aiAnswerType(raw: unknown): unknown {
  const word = typeof raw === 'string' ? raw.trim().toLowerCase() : raw;
  return word === 'income' || word === 'expense' ? word : raw;
}

// The calendar day an ISO time starts with: «2026-11-03T22:30:00Z» is the 3rd, the day the AI wrote
const ISO_TIME = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}/;

/** The day the AI wrote, as it wrote it: the calendar day of an ISO time, any other string trimmed (#506). */
export function aiAnswerCalendarDay(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  return ISO_TIME.exec(text)?.[1] ?? text;
}

/**
 * The day of a record the AI dated (#300): a real day up to the day of input, `doubtful` false. An ISO time is the
 * day it writes, not that day in Tashkent: the model was told the day as a date. Anything else — another format
 * («04.11.2026», which `new Date` read as April 11th), a day that does not exist («2026-11-31»), a day after `today`
 * — is the day of input, `doubtful`, for the person to check. No date at all is the day of input too, as the prompt
 * asks: nothing to check.
 */
export function aiAnswerDay(raw: unknown, today: string): { date: string; doubtful: boolean } {
  if (raw === undefined || raw === null || raw === '') return { date: today, doubtful: false };
  const date = aiAnswerCalendarDay(raw);
  return isValidDateOnly(date) && date <= today ? { date, doubtful: false } : { date: today, doubtful: true };
}
