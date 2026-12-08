import { Transaction } from './transactionEntity';
import { MINOR_PER_MAJOR } from '../../../shared/domain/money/money';
import { addDaysToDateOnly, isValidDateOnly } from '../../../shared/domain/dates/dateOnly';

/**
 * The AI assistant of «Спросить Kapelka» (#896): a phrase that asks to change or delete past records. The AI turns the
 * phrase into a target — the conditions the phrase names — and the server finds the records itself, among the user's
 * own: no record leaves the server for the AI.
 */

/** What the phrase says about the records it means: «2 дня назад … 24 тысячи», «вчерашнее такси». */
export interface RecordTarget {
  /** Days on the user's calendar (YYYY-MM-DD), both included. */
  from?: string;
  to?: string;
  /** Major units of the record's currency: «24 тысячи» is 24000. */
  amount?: number;
  /** What the record was: «такси», «Korzinka», a category name. */
  words?: string[];
  type?: 'income' | 'expense';
  /** «все такси за вчера»: every record found, not one of them. */
  all?: boolean;
}

/** The new values a phrase asks for; at least one. */
export interface RecordChanges {
  amount?: number;
  date?: string;
  note?: string;
  category?: string;
  type?: 'income' | 'expense';
}

/** What the AI made of a phrase: an answer to a question, or a command over the records. */
export type AssistantTurn =
  | { kind: 'answer'; text: string }
  | { kind: 'change'; target: RecordTarget; changes: RecordChanges }
  | { kind: 'delete'; target: RecordTarget };

/** What the assistant is asked: the phrase, the facts of `buildAskFacts` and the day they are counted to. */
export interface AssistantRequest {
  question: string;
  facts: string;
  today: string;
  userId?: string;
}

/**
 * A step the assistant offers or has made (#896). Clients send it back as they got it to `POST /api/ask/apply` — to
 * confirm, to choose or to undo; the server checks it again there: the records must be the person's own.
 */
export type AssistantAction =
  | { kind: 'update'; edits: Array<{ id: string; fields: EditFields }> }
  | { kind: 'delete'; ids: string[] }
  | { kind: 'restore'; ids: string[] };

/** The part of an assistant's reply beyond its text. */
export interface AssistantOutcome {
  /** Records were changed: clients read them again. `undo` puts them back as they were. */
  done?: { undo: AssistantAction };
  /** Nothing changes until the person confirms: a delete, or an edit of several records. */
  confirm?: { label: string; action: AssistantAction };
  /** Several records fit: the person picks one, and the pick is the action. */
  choices?: Array<{ label: string; action: AssistantAction }>;
}

/**
 * The verbs of a command over past records, as a person tells the app to do it: «удали», «поправь», «исправь»… — the
 * imperative only, so «поменял масло 300к» or «удалил приложение» stay records to write. Also «не 18, а 22» and «на
 * самом деле».
 */
const COMMAND_PATTERN = new RegExp(
  '(?<![\\p{L}])(?:' + [
    'удали(?:те)?', 'удалить', 'убери(?:те)?', 'сотри(?:те)?', 'поправь(?:те)?', 'исправь(?:те)?', 'измени(?:те)?',
    'поменяй(?:те)?', 'замени(?:те)?', 'перенеси(?:те)?',
  ].join('|') + ')(?![\\p{L}])|(?<![\\p{L}])не\\s+\\d[\\d\\s.,]*\\p{L}*\\s*,?\\s*а\\s+\\d|на\\s+самом\\s+деле',
  'iu'
);

/** True when the phrase reads as a command over past records, not a record to write (#896). */
export function looksLikeRecordCommand(text: string): boolean {
  return COMMAND_PATTERN.test(text.replace(/ё/gi, 'е'));
}

/** Without a day in the phrase, the records of the last this many days are searched. */
export const DEFAULT_SEARCH_DAYS = 31;
/** At most this many records are offered to choose from, newest first. */
export const CHOICE_LIMIT = 5;
/** At most this many records one confirmed command changes or deletes. */
export const BULK_LIMIT = 20;

export interface FoundRecords {
  records: Transaction[];
  /**
   * True when the records match all the phrase says. False when a condition found none and was dropped to offer the
   * nearest: such records are only offered to choose from, never changed at once.
   */
  exact: boolean;
}

function lower(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е');
}

/** A word as it is looked for: its stem, so «такси», «такси́» and «таксист» match, as «кофе» does «кофейня». */
function stemOf(word: string): string | null {
  const clean = lower(word).replace(/[^\p{L}\p{N}]+/gu, '');
  if (clean.length < 3) return null;
  return clean.length <= 4 ? clean : clean.slice(0, Math.max(4, clean.length - 2));
}

function majorOf(record: Transaction): number {
  return (record.amountMinor ?? Math.round(record.amount * MINOR_PER_MAJOR)) / MINOR_PER_MAJOR;
}

function dayOf(record: Transaction): string {
  return record.date.slice(0, 10);
}

function newestFirst(a: Transaction, b: Transaction): number {
  return dayOf(b).localeCompare(dayOf(a)) || (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
}

function matchesWords(record: Transaction, stems: string[]): boolean {
  const text = lower(`${record.description ?? ''} ${record.merchant ?? ''} ${record.category ?? ''}`);
  return stems.some(stem => text.includes(stem));
}

/**
 * The records the target means, newest first. Days and type always hold. The amount and the words narrow further; one
 * that would leave nothing is dropped, and what is found then is not `exact` — the person chooses, nothing is changed
 * by a guess.
 */
export function findRecords(records: Transaction[], target: RecordTarget, today: string): FoundRecords {
  const to = target.to && isValidDateOnly(target.to) ? target.to : today;
  const from = target.from && isValidDateOnly(target.from) ? target.from : (target.to ? to : addDaysToDateOnly(today, -(DEFAULT_SEARCH_DAYS - 1)));
  let found = records
    .filter(record => !record.deletedAt && dayOf(record) >= from && dayOf(record) <= to)
    .filter(record => !target.type || record.type === target.type);
  let exact = true;

  if (typeof target.amount === 'number' && target.amount > 0) {
    const amount = target.amount;
    const same = found.filter(record => Math.abs(majorOf(record) - amount) < 0.005);
    const near = found.filter(record => Math.abs(majorOf(record) - amount) <= amount * 0.1);
    if (same.length > 0) found = same;
    else if (near.length > 0) { found = near; exact = false; }
    else exact = false;
  }

  const stems = (target.words ?? []).map(stemOf).filter((stem): stem is string => stem !== null);
  if (stems.length > 0) {
    const named = found.filter(record => matchesWords(record, stems));
    if (named.length > 0) found = named;
    else exact = false;
  }

  return { records: found.sort(newestFirst), exact: exact && found.length > 0 };
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

/** «сегодня», «вчера» or «6 дек». */
export function dayLabel(day: string, today: string): string {
  if (day === today) return 'сегодня';
  if (day === addDaysToDateOnly(today, -1)) return 'вчера';
  const [, month, date] = day.split('-').map(Number);
  return `${date} ${MONTHS[month - 1]}`;
}

/** «24 000 сум» or «12.50 $». */
export function moneyLabel(minor: number, currency: string | undefined): string {
  if (currency === 'USD') {
    const major = minor / MINOR_PER_MAJOR;
    return `${Number.isInteger(major) ? major : major.toFixed(2)} $`;
  }
  return `${String(Math.round(minor / MINOR_PER_MAJOR)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} сум`;
}

function minorOf(record: Transaction): number {
  return record.amountMinor ?? Math.round(record.amount * MINOR_PER_MAJOR);
}

/** The name of a record in a reply: «Такси · 24 000 сум · вчера». */
export function recordLabel(record: Transaction, today: string): string {
  const name = record.description?.trim() || record.merchant?.trim() || record.category;
  return `${name} · ${moneyLabel(minorOf(record), record.currency)} · ${dayLabel(dayOf(record), today)}`;
}

/** The fields of an edit, as the update of a record takes them (`UpdateTransactionRequest`). */
export interface EditFields {
  amountMinor?: number;
  date?: string;
  description?: string | null;
  category?: string;
  categoryId?: string;
  type?: 'income' | 'expense';
}

/** The changes as fields of an edit; null when they change nothing that can be changed. */
export function editFieldsOf(changes: RecordChanges): EditFields | null {
  const fields: EditFields = {};
  if (typeof changes.amount === 'number' && Number.isFinite(changes.amount) && changes.amount > 0) {
    fields.amountMinor = Math.round(changes.amount * MINOR_PER_MAJOR);
  }
  if (changes.date && isValidDateOnly(changes.date)) fields.date = changes.date;
  if (typeof changes.note === 'string' && changes.note.trim()) fields.description = changes.note.trim();
  if (typeof changes.category === 'string' && changes.category.trim()) fields.category = changes.category.trim();
  if (changes.type === 'income' || changes.type === 'expense') fields.type = changes.type;
  return Object.keys(fields).length > 0 ? fields : null;
}

/** The record's values of the fields an edit changes: what «Отменить» writes back. */
export function previousFields(record: Transaction, fields: EditFields): EditFields {
  const previous: EditFields = {};
  if (fields.amountMinor !== undefined) previous.amountMinor = minorOf(record);
  if (fields.date !== undefined) previous.date = dayOf(record);
  if (fields.description !== undefined) previous.description = record.description?.trim() ? record.description : null;
  if (fields.category !== undefined || fields.categoryId !== undefined) {
    if (record.categoryId) previous.categoryId = record.categoryId;
    else previous.category = record.category;
  }
  if (fields.type !== undefined) previous.type = record.type;
  return previous;
}

/** What an edit changed, for the reply: «24 000 → 35 000 сум», «вчера → 5 дек». */
export function describeEdit(before: Transaction, after: Transaction, today: string): string {
  const parts: string[] = [];
  if (minorOf(before) !== minorOf(after)) {
    parts.push(`${moneyLabel(minorOf(before), before.currency)} → ${moneyLabel(minorOf(after), after.currency)}`);
  }
  if (dayOf(before) !== dayOf(after)) parts.push(`${dayLabel(dayOf(before), today)} → ${dayLabel(dayOf(after), today)}`);
  if ((before.category ?? '') !== (after.category ?? '')) parts.push(`${before.category} → ${after.category}`);
  if ((before.description ?? '') !== (after.description ?? '')) parts.push(`заметка «${after.description ?? ''}»`);
  if (before.type !== after.type) parts.push(after.type === 'income' ? 'теперь доход' : 'теперь расход');
  return parts.join(', ');
}
