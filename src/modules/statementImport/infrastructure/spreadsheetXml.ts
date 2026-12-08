import { CellValue, SheetRow } from '../domain/workbook';

/**
 * The parts of SpreadsheetML (ECMA-376) a statement needs: rows, cells, shared strings, sheet names and relationships
 * (#624). The file comes from the user, so everything here is linear in its length (#269, as `redact.ts`): elements are
 * found by `indexOf`, each search starting where the last one ended, never by a lazy `[\s\S]*?` that an unclosed tag
 * sends to the end of the text again at every opening; an unclosed element ends the reading of its parent. The few
 * regular expressions left start a match only where a run starts. Elements may carry a namespace prefix (`x:row`), as
 * the bank's writer emits them.
 */

/** Excel's last column, XFD: a reference past it is no worksheet's, and would make the row a giant array. */
export const MAX_COLUMN_INDEX = 16383;

/** A cell reference past XFD: the file is refused rather than read into gigabytes of empty cells. */
export class ColumnOutOfRangeError extends Error {
  constructor() {
    super('A cell reference past the last Excel column');
    this.name = 'ColumnOutOfRangeError';
  }
}

export interface XmlElement {
  /** What stands between the name and `>` (or `/>`): the attributes. */
  attributes: string;
  /** The text between the start and the end tag; null for an empty element (`<x/>`). */
  inner: string | null;
}

/** A qualified name at a position: `row`, `x:row`. Sticky, so it reads one name and never looks further. */
const QUALIFIED_NAME = /[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?/y;

const localName = (qualified: string) => qualified.slice(qualified.indexOf(':') + 1);

/**
 * Every `local` element of the text, in order, whatever its prefix — at any depth, except inside an element already
 * given. Linear: the search moves only forward, and an element without its end tag or a tag without `>` stops it. One
 * at a time, so a reader that stops early (too many cells) never holds them all.
 */
export function* eachElement(xml: string, local: string): Generator<XmlElement> {
  let position = 0;
  for (;;) {
    const open = xml.indexOf('<', position);
    if (open < 0) break;
    QUALIFIED_NAME.lastIndex = open + 1;
    const name = QUALIFIED_NAME.exec(xml)?.[0];
    if (!name) {
      position = open + 1;
      continue;
    }
    const close = xml.indexOf('>', open);
    if (close < 0) break;
    if (localName(name) !== local) {
      position = close + 1;
      continue;
    }
    const empty = xml[close - 1] === '/';
    const attributes = xml.slice(open + 1 + name.length, empty ? close - 1 : close);
    if (empty) {
      position = close + 1;
      yield { attributes, inner: null };
      continue;
    }
    const endTag = `</${name}>`;
    const end = xml.indexOf(endTag, close + 1);
    if (end < 0) break;
    position = end + endTag.length;
    yield { attributes, inner: xml.slice(close + 1, end) };
  }
}

/** Every `local` element of the text, as eachElement gives them. */
export function elementsNamed(xml: string, local: string): XmlElement[] {
  return [...eachElement(xml, local)];
}

/** The text without every `local` element (Excel's phonetic runs, `rPh`), linear as elementsNamed. */
function withoutElements(xml: string, local: string): string {
  const parts: string[] = [];
  let position = 0;
  let copied = 0;
  for (;;) {
    const open = xml.indexOf('<', position);
    if (open < 0) break;
    QUALIFIED_NAME.lastIndex = open + 1;
    const name = QUALIFIED_NAME.exec(xml)?.[0];
    const close = xml.indexOf('>', open);
    if (close < 0) break;
    if (!name || localName(name) !== local) {
      position = close + 1;
      continue;
    }
    const endTag = `</${name}>`;
    const end = xml[close - 1] === '/' ? close + 1 - endTag.length : xml.indexOf(endTag, close + 1);
    if (end < 0) break;
    parts.push(xml.slice(copied, open));
    copied = end + endTag.length;
    position = copied;
  }
  parts.push(xml.slice(copied));
  return parts.join('');
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** XML entities and Excel's own `_x000D_` escapes. A character reference past Unicode is dropped. */
export function decodeXmlText(text: string): string {
  return text
    .replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|lt|gt|amp|quot|apos);/g, (_match, name: string) => {
      if (!name.startsWith('#')) return ENTITIES[name];
      const code = name.startsWith('#x') ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * The attributes of a start tag's inside, by name with its prefix dropped (`r:id` → `id`). A name starts only where a
 * run of name characters starts (the lookbehind), so a long run without `=` is read once, not from each of its letters.
 */
export function attributesOf(tagInside: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of tagInside.matchAll(/(?<![\w.:-])([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attributes[localName(match[1])] = decodeXmlText(match[2] ?? match[3] ?? '');
  }
  return attributes;
}

/** Every `local` element as its attributes: sheets, relationships, the workbook's properties. */
export function elementsOf(xml: string, local: string): Record<string, string>[] {
  return elementsNamed(xml, local).map(element => attributesOf(element.attributes));
}

/** The text of every `<t>` inside a fragment, joined: a plain string or the runs of rich text; phonetic runs skipped. */
function textOf(fragment: string): string {
  return decodeXmlText(elementsNamed(withoutElements(fragment, 'rPh'), 't').map(t => t.inner ?? '').join(''));
}

/**
 * `xl/sharedStrings.xml`: the strings cells of type `s` point to by index; an empty `<si/>` keeps its place. Each string
 * counts as a cell of the file's budget as it is read (#632): fifty kilobytes of `<si/>` are refused, not held.
 */
export function readSharedStrings(xml: string, limits?: SheetLimits): string[] {
  const strings: string[] = [];
  for (const si of eachElement(xml, 'si')) {
    if (limits) countCells(limits, 1);
    strings.push(si.inner === null ? '' : textOf(si.inner));
  }
  return strings;
}

/** `B12` → 1: the column of a cell reference, from 0; null for no reference. Past XFD — ColumnOutOfRangeError. */
function columnIndex(reference: string): number | null {
  const letters = /^([A-Za-z]+)\d*$/.exec(reference)?.[1];
  if (!letters) return null;
  if (letters.length > 3) throw new ColumnOutOfRangeError();
  const index = [...letters.toUpperCase()].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
  if (index > MAX_COLUMN_INDEX) throw new ColumnOutOfRangeError();
  return index;
}

function cellValue(type: string | undefined, inner: string, sharedStrings: string[]): CellValue {
  const first = eachElement(inner, 'v').next();
  const raw = first.done ? undefined : (first.value.inner ?? undefined);
  switch (type) {
    case 's':
      return raw === undefined ? null : (sharedStrings[Number(raw)] ?? null);
    case 'inlineStr':
      return textOf(inner);
    case 'str':
    case 'd':
      return raw === undefined ? null : decodeXmlText(raw);
    case 'b':
      return raw === undefined ? null : raw === '1' ? 'TRUE' : 'FALSE';
    case 'e':
      return null;
    default: {
      if (raw === undefined || raw.trim() === '') return null;
      const number = Number(raw);
      return Number.isFinite(number) ? number : decodeXmlText(raw);
    }
  }
}

/** A row's cells, each counted as it is read (#632): a row of a million `<c/>` stops at the budget, not after. */
function cellsOf(rowInner: string, sharedStrings: string[], limits: SheetLimits): CellValue[] {
  const cells: CellValue[] = [];
  for (const cell of eachElement(rowInner, 'c')) {
    const attributes = attributesOf(cell.attributes);
    const index = attributes.r === undefined ? cells.length : columnIndex(attributes.r) ?? cells.length;
    if (index > MAX_COLUMN_INDEX) throw new ColumnOutOfRangeError();
    // The empty cells before it are held too: they count
    countCells(limits, Math.max(index + 1 - cells.length, 1));
    while (cells.length < index) cells.push(null);
    cells[index] = cell.inner === null ? null : cellValue(attributes.t, cell.inner, sharedStrings);
  }
  return cells;
}

/** How much of a worksheet is read: a statement of a year is a few thousand rows. */
export interface SheetLimits {
  /** Cells read so far in this file, across its sheets; the reading stops past `maxCells`. */
  cellsRead: { count: number };
  maxCells: number;
}

/** The file has more cells than any statement: refused rather than held in memory. */
export class TooManyCellsError extends Error {
  constructor() {
    super('The workbook has more cells than a statement');
    this.name = 'TooManyCellsError';
  }
}

function countCells(limits: SheetLimits, count: number): void {
  limits.cellsRead.count += count;
  if (limits.cellsRead.count > limits.maxCells) throw new TooManyCellsError();
}

/** A worksheet's rows that have cells, numbered as Excel shows them. */
export function readSheetRows(xml: string, sharedStrings: string[], limits: SheetLimits): SheetRow[] {
  const rows: SheetRow[] = [];
  for (const row of eachElement(xml, 'row')) {
    const declared = Number(attributesOf(row.attributes).r);
    const number = Number.isInteger(declared) && declared > 0 ? declared : (rows[rows.length - 1]?.number ?? 0) + 1;
    const cells = row.inner === null ? [] : cellsOf(row.inner, sharedStrings, limits);
    // A row without cells is still a row read
    if (cells.length === 0) countCells(limits, 1);
    if (cells.some(cell => cell !== null)) rows.push({ number, cells });
  }
  return rows;
}
