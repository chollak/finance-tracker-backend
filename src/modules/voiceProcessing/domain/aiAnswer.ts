import { isValidDateOnly } from '../../../shared/domain/dates/dateOnly';
import { readWrittenNumber, writtenNumbersIn } from './writtenNumber';

/**
 * The amount of an item of the AI's answer (#300). A number is taken as is; a string is read as the phrase writes
 * numbers: «25 000» is 25 000 and «150,000» 150 000 — `parseFloat` read them as 25 and 150. A string with words
 * around its number («25000 сум») gives that number. Zero when it names none: the item has no amount.
 */
export function aiAnswerAmount(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (typeof raw !== 'string') return 0;
  const whole = readWrittenNumber(raw.trim());
  if (whole !== null) return whole;
  const [first] = writtenNumbersIn(raw);
  return (first && readWrittenNumber(first.token)) || 0;
}

// The calendar day an ISO time starts with: «2026-11-03T22:30:00Z» is the 3rd, the day the AI wrote
const ISO_TIME = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}/;

/**
 * The day of a record the AI dated (#300): a real day up to the day of input, `doubtful` false. An ISO time is the
 * day it writes, not that day in Tashkent: the model was told the day as a date. Anything else — another format
 * («04.11.2026», which `new Date` read as April 11th), a day that does not exist («2026-11-31»), a day after `today`
 * — is the day of input, `doubtful`, for the person to check. No date at all is the day of input too, as the prompt
 * asks: nothing to check.
 */
export function aiAnswerDay(raw: unknown, today: string): { date: string; doubtful: boolean } {
  if (raw === undefined || raw === null || raw === '') return { date: today, doubtful: false };
  const text = typeof raw === 'string' ? raw.trim() : '';
  const date = ISO_TIME.exec(text)?.[1] ?? text;
  return isValidDateOnly(date) && date <= today ? { date, doubtful: false } : { date: today, doubtful: true };
}
