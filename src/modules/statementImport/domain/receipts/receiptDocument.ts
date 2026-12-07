import { DateTimeParts, normalizeText, parseAmount, toMinorUnits } from '../statementCells';

/**
 * The text of a bank receipt as the phone read it (#629): PDFKit's text of a PDF, or Vision's text of a picture made
 * rows — the pieces Vision saw side by side on one row joined by a tab, left to right («Сумма\t8 000 сум»). The same
 * receipt comes in either way — a label and its value on one line, after a colon or a tab, or on the next line — so
 * every reader asks for a value by its label, never by its position.
 */
export interface ReceiptDocument {
  /** Non-empty lines; the pieces of a row trimmed, whitespace folded, joined by one tab. */
  lines: string[];
  /** The lines normalized (`normalizeText`): lower case, «ё» as «е», a tab as a space — of the same length. */
  normalized: string[];
  /** The whole text normalized, for recognising the bank. */
  text: string;
  /** The name of the shared file, normalized; '' when the phone did not give one. */
  fileName: string;
}

export function receiptDocumentOf(text: string, fileName = ''): ReceiptDocument {
  const lines = text
    .split(/\r?\n/)
    .map(line => line
      .split('\t')
      .map(piece => piece.replace(/[\s  ]+/g, ' ').trim())
      .filter(piece => piece !== '')
      .join('\t'))
    .filter(line => line !== '');
  const normalized = lines.map(line => normalizeText(line));
  return { lines, normalized, text: normalized.join('\n'), fileName: normalizeText(fileName) };
}

/** A value and where it stands: `line` holds the value, `labelLine` the label (the same line or the one above). */
interface LabelledValue {
  /** As written, the pieces of a row still apart by a tab. */
  raw: string;
  line: number;
  labelLine: number;
}

function labelledValue(doc: ReceiptDocument, labels: readonly RegExp[]): LabelledValue | null {
  for (const label of labels) {
    for (let index = 0; index < doc.normalized.length; index += 1) {
      const match = label.exec(doc.normalized[index]);
      if (!match || match.index !== 0) continue;
      const rest = doc.lines[index].slice(match[0].length).replace(/^[\s:–—-]+/, '').trim();
      if (rest !== '') return { raw: rest, line: index, labelLine: index };
      const next = doc.lines[index + 1];
      return next === undefined ? null : { raw: next, line: index + 1, labelLine: index };
    }
  }
  return null;
}

/**
 * The value written after a label: the rest of the label's line (without «:»), or — when the line holds only the
 * label — the next line, the pieces of a row joined by a space. The first label found wins; a label is matched at the
 * start of a line, so «Итого» does not find «Сумма итого к оплате» of another field. Null when no line starts with it.
 */
export function valueAfter(doc: ReceiptDocument, labels: readonly RegExp[]): string | null {
  return labelledValue(doc, labels)?.raw.replace(/\t/g, ' ') ?? null;
}

/**
 * A value a picture may wrap onto the rows below (Payme's receipt number): the value, then each next row that is all
 * `piece`, while the whole still fits `maxLength` — so a row of digits under a complete number is not taken. Only a
 * value that is itself all `piece` is continued.
 */
export function wrappedValueAfter(doc: ReceiptDocument, labels: readonly RegExp[], piece: RegExp, maxLength: number): string | null {
  const found = labelledValue(doc, labels);
  if (found === null) return null;
  const own = found.raw.replace(/\s+/g, '');
  if (!piece.test(own)) return valueAfter(doc, labels);
  let value = own;
  for (let index = found.line + 1; index < doc.lines.length; index += 1) {
    const next = doc.lines[index];
    if (!piece.test(next) || value.length + next.length > maxLength) break;
    value += next;
  }
  // A wrap fills the value to its whole length (#647): a short number keeps the row of digits under it out
  return value.length === maxLength ? value : own;
}

/** A holder's name as banks write it beside a card: a surname and initials («Иван И.», «Петрова А.Б.»). */
const HOLDER_NAME = /^\p{L}[\p{L}'’-]*(?: \p{L}[\p{L}'’-]*)* \p{L}\.(?: ?\p{L}\.)?$/u;

/**
 * The card written after a label, with its holder. A picture may put them on two rows (Alif): the name on the
 * label's row and the card on the next, or the name a row above the label and the card a row below, the label
 * between them. Null when no card is found there.
 */
/**
 * A line that starts with another field's label (#647): «Карта получателя» under an empty «Карта отправителя». A card
 * is never read through it — it is that field's.
 */
const FIELD_LABEL = /^(?:карта|отправитель|получатель|сумма|комиссия|итого|дата|время|статус|номер|sender|receiver)(?![\p{L}])/u;

const isFieldLabel = (doc: ReceiptDocument, line: number) => FIELD_LABEL.test(doc.normalized[line] ?? '');

export function cardAfter(doc: ReceiptDocument, labels: readonly RegExp[]): { last4: string; name: string } | null {
  const found = labelledValue(doc, labels);
  if (found === null) return null;
  // The label alone on its line, and the next line another field's: this one is empty
  if (found.line !== found.labelLine && isFieldLabel(doc, found.line)) return null;
  const value = found.raw.replace(/\t/g, ' ');
  const card = cardOfText(value);
  if (card === null) {
    const next = doc.lines[found.line + 1];
    if (next === undefined || isFieldLabel(doc, found.line + 1)) return null;
    return cardOfText(`${value} ${next.replace(/\t/g, ' ')}`);
  }
  if (card.name !== '') return card;
  const above = doc.lines[found.labelLine - 1];
  return above !== undefined && HOLDER_NAME.test(above) ? { ...card, name: above } : card;
}

/** An amount in sums written after a label: «2 000.00 сум», «8 000 сум», «2 500,00 UZS». Minor units, or null. */
export function amountAfter(doc: ReceiptDocument, labels: readonly RegExp[]): number | null {
  const found = labelledValue(doc, labels);
  return found === null ? null : amountOfText(found.raw);
}

/**
 * A number as receipts write it: groups of three after the first («8 000», «1,234,567») or digits without groups, then
 * maybe one or two decimals. Groups of three only, so a date OCR glued to the amount («8 000 05.12.2026») is not read
 * into it; a group is split by a space, never a tab — a tab parts two pieces of a row. The match succeeds at the first
 * digit and each part stops at the first character it cannot take: linear.
 */
const AMOUNT = /(?:\d{1,3}(?:[   .,'’]\d{3})+|\d+)(?:[.,]\d{1,2})?(?!\d)/;

/** A date, maybe with its time, that a row may put before the amount («05.12.2026 18:40 8 000 сум»). */
const DATE_BEFORE_AMOUNT = /(?<!\d)\d{1,2}[./-]\d{1,2}[./-]\d{4}(?:,?\s+\d{1,2}:\d{2}(?::\d{2})?)?(?!\d)/g;

/** One mark parts every group: «8 000.000» is refused — 8 000 or 8 000 000 is a guess. Spaces of any width are one mark. */
function groupsAgree(number: string): boolean {
  const marks = number.replace(/[.,]\d{1,2}$/, '').replace(/\d/g, '').replace(/[  ]/g, ' ');
  return new Set(marks).size <= 1;
}

/**
 * The first number of a line as an amount in sums (dates, the word «сум» and a code after it are dropped), in minor
 * units. Null when there is none, when its groups are parted by different marks, or when it does not fit a safe
 * integer of minor units (a run of digits OCR read off a code).
 */
export function amountOfText(value: string): number | null {
  const text = value.replace(DATE_BEFORE_AMOUNT, ' ');
  const number = AMOUNT.exec(text);
  if (!number || !groupsAgree(number[0])) return null;
  // A time or an ISO date before the amount («18:40\t8 000», «2026-12-05\t8 000», #647): its first number is not the
  // amount — refused, not read as 18 or 2026
  if (/^[:-]\d/.test(text.slice(number.index + number[0].length))) return null;
  const parsed = parseAmount(number[0]);
  if (parsed === null) return null;
  const minor = toMinorUnits(parsed.value);
  return Number.isSafeInteger(minor) ? minor : null;
}

/** An amount in sums (`amountOfText`); null when the text names another currency («10.00 USD») — an operation is in sums. */
export function sumsOfText(value: string): number | null {
  const currency = /(?<![A-Za-z])([A-Z]{3})(?![A-Za-z])/.exec(value)?.[1];
  return currency === undefined || currency === 'UZS' ? amountOfText(value) : null;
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
