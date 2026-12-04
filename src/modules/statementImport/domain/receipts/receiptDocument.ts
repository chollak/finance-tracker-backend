import { DateTimeParts, normalizeText, parseAmount, toMinorUnits } from '../statementCells';

/**
 * The text of a bank receipt as the phone read it (#629): PDFKit's text of a PDF or Vision's lines of a picture. The
 * same receipt comes in either way — a label and its value on one line («Сумма 8 000 сум»), after a colon, or on the
 * next line — so every reader asks for a value by its label, never by its position.
 */
export interface ReceiptDocument {
  /** Non-empty lines, trimmed, whitespace folded. */
  lines: string[];
  /** The lines normalized (`normalizeText`): lower case, «ё» as «е». */
  normalized: string[];
  /** The whole text normalized, for recognising the bank. */
  text: string;
  /** The name of the shared file, normalized; '' when the phone did not give one. */
  fileName: string;
}

export function receiptDocumentOf(text: string, fileName = ''): ReceiptDocument {
  const lines = text
    .split(/\r?\n/)
    .map(line => line.replace(/[\s  ]+/g, ' ').trim())
    .filter(line => line !== '');
  const normalized = lines.map(line => normalizeText(line));
  return { lines, normalized, text: normalized.join('\n'), fileName: normalizeText(fileName) };
}

/**
 * The value written after a label: the rest of the label's line (without «:»), or — when the line holds only the
 * label — the next line. The first label found wins; a label is matched at the start of a line, so «Итого» does not
 * find «Сумма итого к оплате» of another field. Null when no line starts with the label.
 */
export function valueAfter(doc: ReceiptDocument, labels: readonly RegExp[]): string | null {
  for (const label of labels) {
    for (let index = 0; index < doc.normalized.length; index += 1) {
      const match = label.exec(doc.normalized[index]);
      if (!match || match.index !== 0) continue;
      const rest = doc.lines[index].slice(match[0].length).replace(/^[\s:–—-]+/, '').trim();
      if (rest !== '') return rest;
      const next = doc.lines[index + 1];
      return next === undefined ? null : next;
    }
  }
  return null;
}

/** An amount in sums written after a label: «2 000.00 сум», «8 000 сум», «2 500,00 UZS». Minor units, or null. */
export function amountAfter(doc: ReceiptDocument, labels: readonly RegExp[]): number | null {
  const value = valueAfter(doc, labels);
  if (value === null) return null;
  return amountOfText(value);
}

/**
 * A number as receipts write it: groups of three after the first («8 000», «1,234,567») or digits without groups, then
 * maybe one or two decimals. Groups of three only, so a date OCR glued to the amount («8 000 05.12.2026») is not read
 * into it. The match succeeds at the first digit and each part stops at the first character it cannot take: linear.
 */
const AMOUNT = /(?:\d{1,3}(?:[\s  .,'’]\d{3})+|\d+)(?:[.,]\d{1,2})?(?!\d)/;

/**
 * The first number of a line as an amount in sums (the word «сум» and a code after it are dropped), in minor units.
 * Null when there is none, or when it does not fit a safe integer of minor units (a run of digits OCR read off a code).
 */
export function amountOfText(value: string): number | null {
  const number = AMOUNT.exec(value);
  if (!number) return null;
  const parsed = parseAmount(number[0]);
  if (parsed === null) return null;
  const minor = toMinorUnits(parsed.value);
  return Number.isSafeInteger(minor) ? minor : null;
}

const DATE_TIME = /(\d{1,2})[./-](\d{1,2})[./-](\d{4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?/;

/** A local date and time anywhere in the text: `12/11/2026, 14:05:33`, `03.12.2026 09:15:04`, `05.12.2026 18:40`. */
export function dateTimeOfText(text: string): DateTimeParts | null {
  const match = DATE_TIME.exec(text);
  if (!match) return null;
  const parts: DateTimeParts = {
    day: Number(match[1]),
    month: Number(match[2]),
    year: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
    second: Number(match[6] ?? 0),
  };
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second));
  const valid =
    date.getUTCFullYear() === parts.year && date.getUTCMonth() === parts.month - 1 && date.getUTCDate() === parts.day &&
    date.getUTCHours() === parts.hour && date.getUTCMinutes() === parts.minute && date.getUTCSeconds() === parts.second;
  return valid ? parts : null;
}

/** The time written after one of the labels, else the first time anywhere in the text. */
export function dateTimeAfter(doc: ReceiptDocument, labels: readonly RegExp[]): DateTimeParts | null {
  const value = valueAfter(doc, labels);
  const labelled = value === null ? null : dateTimeOfText(value);
  return labelled ?? dateTimeOfText(doc.lines.join('\n'));
}

/**
 * A card and its holder as receipts write them: «**1111 · Иван И.», «Иван И. UZCARD**1111», «4466 13** **** 0455».
 * The last four digits after a mask; the name is the rest, without the card's brand and separators. A mask starts
 * only where a run of mask characters starts (`(?<!…)`): otherwise a long run is tried again from each of its
 * characters — quadratic, 0.6 s for 20 000 «x».
 */
export function cardOfText(value: string | null): { last4: string; name: string } | null {
  if (value === null) return null;
  const masked =
    /(?<![*•xх])[*•xх]{2,}\s?(\d{4})(?!\d)/i.exec(value) ?? /\d{2,6}[*•]{2}[\s*•]*(\d{4})(?!\d)/.exec(value);
  if (!masked) return null;
  const name = (value.slice(0, masked.index) + ' ' + value.slice(masked.index + masked[0].length))
    .replace(/\b(?:uzcard|humo|visa|mastercard|mc)\b/gi, ' ')
    .replace(/[·•|,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { last4: masked[1], name };
}
