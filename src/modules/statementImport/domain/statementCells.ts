import { StatementStatus } from './statementOperation';
import { CellValue } from './workbook';

/**
 * Reading the cells of a statement (#624): amounts and times as text or as Excel numbers, the columns by their header,
 * the card by its last four digits. The banks' files are not seen by the tests — only made-up ones — so each reader
 * takes the ways a bank may write a value, not one.
 */

/** A wall-clock time: what the file says, before a zone is applied. */
export interface DateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** Tashkent is UTC+5 all year (no daylight saving since 1991). */
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;
/** Day 0 of Excel's date numbers: 1899-12-30 (the 1900 system with its leap-year bug), 1904-01-01 in the 1904 one. */
const EXCEL_EPOCH_1900_MS = Date.UTC(1899, 11, 30);
const EXCEL_EPOCH_1904_MS = Date.UTC(1904, 0, 1);
/** A date number above this is not a date of this century's statements (year 2173). */
const MAX_EXCEL_SERIAL = 100000;

const DMY = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const YMD = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

/** Lower case, «ё» as «е», single spaces: how headers and type names are compared. */
export function normalizeText(value: CellValue): string {
  if (value === null) return '';
  return String(value)
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[\s  ]+/g, ' ')
    .trim();
}

/** Text to show: every run of whitespace (a line break, a trailing tab) as one space, trimmed. */
export function cleanText(value: CellValue): string {
  return cellText(value).replace(/\s+/g, ' ');
}

/** The cell as trimmed text; a number as written. */
export function cellText(value: CellValue): string {
  return value === null ? '' : String(value).trim();
}

function validParts(parts: DateTimeParts): DateTimeParts | null {
  const { year, month, day, hour, minute, second } = parts;
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const same =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day &&
    date.getUTCHours() === hour && date.getUTCMinutes() === minute && date.getUTCSeconds() === second;
  return same ? parts : null;
}

function partsOfMs(ms: number): DateTimeParts {
  const date = new Date(ms);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  };
}

function partsOfText(text: string): DateTimeParts | null {
  const dmy = DMY.exec(text);
  const ymd = dmy ? null : YMD.exec(text);
  if (!dmy && !ymd) return null;
  const [day, month, year] = dmy ? [dmy[1], dmy[2], dmy[3]] : [ymd![3], ymd![2], ymd![1]];
  const [hour, minute, second] = (dmy ?? ymd)!.slice(4, 7);
  return validParts({
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour ?? 0),
    minute: Number(minute ?? 0),
    second: Number(second ?? 0),
  });
}

/**
 * A cell's time as the file writes it: text `16.11.2026 03:02[:15]`, `2026-11-16 03:02[:15]`, or an Excel date number
 * (days from the epoch, the time as a fraction, rounded to the second). Null for anything else.
 */
export function parseLocalDateTime(value: CellValue, date1904: boolean): DateTimeParts | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0 || value > MAX_EXCEL_SERIAL) return null;
    const epoch = date1904 ? EXCEL_EPOCH_1904_MS : EXCEL_EPOCH_1900_MS;
    return partsOfMs(epoch + Math.round(value * 86400) * 1000);
  }
  const text = cellText(value);
  return text ? partsOfText(text) : null;
}

export interface TimeOfDay {
  hour: number;
  minute: number;
  second: number;
}

const TIME_OF_DAY = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** A time-of-day cell (Payme's «Время платежа»): text `HH:MM[:SS]` or Excel's fraction of a day. Null for anything else. */
export function parseTimeOfDay(value: CellValue): TimeOfDay | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || value >= 1) return null;
    const seconds = Math.round(value * 86400) % 86400;
    return { hour: Math.floor(seconds / 3600), minute: Math.floor((seconds % 3600) / 60), second: seconds % 60 };
  }
  const match = TIME_OF_DAY.exec(cellText(value));
  if (!match) return null;
  const [hour, minute, second] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  return hour < 24 && minute < 60 && second < 60 ? { hour, minute, second } : null;
}

const pad = (value: number, length = 2) => String(value).padStart(length, '0');

function tashkentIso(parts: DateTimeParts): string {
  const { year, month, day, hour, minute, second } = parts;
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}+05:00`;
}

/** A Tashkent wall-clock time (Payme) as the operation's `occurredAt`. */
export function occurredAtFromLocal(parts: DateTimeParts): string {
  return tashkentIso(parts);
}

/** A UTC time (TBC) as the operation's `occurredAt` in Tashkent time: 03:02 UTC is 08:02, 20:30 UTC the next day's 01:30. */
export function occurredAtFromUtc(parts: DateTimeParts): string {
  const utcMs = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return tashkentIso(partsOfMs(utcMs + TASHKENT_OFFSET_MS));
}

export interface ParsedAmount {
  /** Major units, signed as the file writes it. */
  value: number;
  /** A three-letter code written in the same cell (`-15 000,00 KZT`), otherwise null. */
  currency: string | null;
}

const CURRENCY_CODE = /(?:^|[\s\d])([A-Z]{3})$|^([A-Z]{3})(?=[\s\d+\-−])/;
const PLAIN_NUMBER = /^[-+]?\d+(?:\.\d+)?$/;

/** The number of a text amount: the last of «,» and «.» before 1–2 digits is the decimal point, the rest group digits. */
function numberOfText(text: string): number | null {
  let digits = text.replace(/[\s  ']/g, '').replace(/[−–]/g, '-');
  const comma = digits.lastIndexOf(',');
  const dot = digits.lastIndexOf('.');
  const decimalAt = Math.max(comma, dot);
  if (decimalAt >= 0 && /^\d{1,2}$/.test(digits.slice(decimalAt + 1))) {
    digits = `${digits.slice(0, decimalAt).replace(/[.,]/g, '')}.${digits.slice(decimalAt + 1)}`;
  } else {
    digits = digits.replace(/[.,]/g, '');
  }
  return PLAIN_NUMBER.test(digits) ? Number(digits) : null;
}

/** An amount cell: a number, or text with spaces, a decimal comma, a minus sign and maybe a currency code. */
export function parseAmount(value: CellValue): ParsedAmount | null {
  if (typeof value === 'number') return Number.isFinite(value) ? { value, currency: null } : null;
  const text = cellText(value);
  if (!text) return null;
  const code = CURRENCY_CODE.exec(text);
  const currency = code ? (code[1] ?? code[2]) : null;
  const number = numberOfText(currency ? text.replace(currency, '') : text);
  return number === null ? null : { value: number, currency };
}

/** Major units to minor units of a currency with two decimals: 1234.56 → 123456, no float drift. */
export function toMinorUnits(value: number): number {
  return Math.round(Math.abs(value) * 100);
}

/** Major units rounded to the cent, without the sign: what `originalAmount` keeps. */
export function roundMajor(value: number): number {
  return Math.round(Math.abs(value) * 100) / 100;
}

/** The last four digits of a card number however it is masked (`4400 00** **** 0042`), or null. */
export function cardLast4Of(value: CellValue): string | null {
  const match = /(\d{4})$/.exec(cellText(value));
  return match ? match[1] : null;
}

/** The index of the first header cell equal to one of the names (normalized), or -1. */
export function findColumn(header: CellValue[], names: readonly string[]): number {
  const normalized = header.map(normalizeText);
  for (const name of names) {
    const index = normalized.indexOf(name);
    if (index >= 0) return index;
  }
  return -1;
}

/** The cell of a column, null when the column is not in the file or the row is shorter. */
export function cellAt(cells: CellValue[], column: number): CellValue {
  return column >= 0 && column < cells.length ? cells[column] : null;
}

/**
 * The state of a row: «Ожидается» — pending; «Завершено», «Оплачен» or nothing — completed; any other word (declined,
 * cancelled, refunded) — other, kept as written.
 */
export function statusOf(value: CellValue): { status: StatementStatus; statusLabel: string } {
  const statusLabel = cleanText(value);
  const word = normalizeText(value);
  if (/^ожида/.test(word)) return { status: 'pending', statusLabel };
  if (word === '' || /^(завершен|оплачен|проведен|выполнен|успешн)/.test(word)) return { status: 'completed', statusLabel };
  return { status: 'other', statusLabel };
}

/** A row's cells as written, for its id: text with its spaces folded, a number as is. */
export function rawKeyOf(cells: CellValue[], columns: number[]): string {
  return JSON.stringify(columns.map(column => {
    const value = cellAt(cells, column);
    return typeof value === 'number' ? value : cleanText(value);
  }));
}
