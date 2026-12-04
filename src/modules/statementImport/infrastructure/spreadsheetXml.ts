import { CellValue, SheetRow } from '../domain/workbook';

/**
 * The parts of SpreadsheetML (ECMA-376) a statement needs, read with regular expressions over the few elements that
 * matter: rows, cells, shared strings, sheet names and relationships (#624). Elements may carry a namespace prefix
 * (`x:row`), as some writers emit. Every pattern is linear: no nested quantifiers.
 */

const P = '(?:[\\w.-]+:)?';

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** XML entities and Excel's own `_x000D_` escapes. */
export function decodeXmlText(text: string): string {
  return text
    .replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_match, name: string) => {
      if (name.startsWith('#x')) return String.fromCodePoint(parseInt(name.slice(2), 16));
      if (name.startsWith('#')) return String.fromCodePoint(parseInt(name.slice(1), 10));
      return ENTITIES[name];
    })
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** The attributes of a start tag's inside, by name with its prefix dropped (`r:id` → `id`). */
export function attributesOf(tagInside: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of tagInside.matchAll(/([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const name = match[1].includes(':') ? match[1].slice(match[1].indexOf(':') + 1) : match[1];
    attributes[name] = decodeXmlText(match[2] ?? match[3] ?? '');
  }
  return attributes;
}

/** Every start or empty tag of an element, as its attributes. */
export function elementsOf(xml: string, element: string): Record<string, string>[] {
  const pattern = new RegExp(`<${P}${element}\\b([^>]*)>`, 'g');
  return [...xml.matchAll(pattern)].map(match => attributesOf(match[1].replace(/\/$/, '')));
}

/** The text of every `<t>` inside a fragment, joined: a plain string or the runs of rich text. Phonetic runs are skipped. */
function textOf(fragment: string): string {
  const withoutPhonetic = fragment.replace(new RegExp(`<${P}rPh\\b[\\s\\S]*?</${P}rPh>`, 'g'), '');
  const texts = [...withoutPhonetic.matchAll(new RegExp(`<${P}t(?:\\s[^>]*)?>([\\s\\S]*?)</${P}t>`, 'g'))];
  return decodeXmlText(texts.map(match => match[1]).join(''));
}

/** `xl/sharedStrings.xml`: the strings cells of type `s` point to by index. */
export function readSharedStrings(xml: string): string[] {
  const pattern = new RegExp(`<${P}si\\b[^>]*>([\\s\\S]*?)</${P}si>|<${P}si\\b[^>]*/>`, 'g');
  return [...xml.matchAll(pattern)].map(match => (match[1] === undefined ? '' : textOf(match[1])));
}

/** `B12` → 1: the column of a cell reference, from 0. */
function columnIndex(reference: string): number | null {
  const letters = /^([A-Z]+)\d*$/i.exec(reference)?.[1];
  if (!letters) return null;
  return [...letters.toUpperCase()].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

function cellValue(attributes: Record<string, string>, inside: string, sharedStrings: string[]): CellValue {
  const raw = new RegExp(`<${P}v>([\\s\\S]*?)</${P}v>`).exec(inside)?.[1];
  switch (attributes.t) {
    case 's': {
      const string = raw === undefined ? undefined : sharedStrings[Number(raw)];
      return string ?? null;
    }
    case 'inlineStr':
      return textOf(inside);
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

function cellsOf(rowInside: string, sharedStrings: string[]): CellValue[] {
  const cells: CellValue[] = [];
  const pattern = new RegExp(`<${P}c\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${P}c>)`, 'g');
  for (const match of rowInside.matchAll(pattern)) {
    const attributes = attributesOf(match[1]);
    const index = attributes.r === undefined ? cells.length : columnIndex(attributes.r) ?? cells.length;
    while (cells.length < index) cells.push(null);
    cells[index] = match[2] === undefined ? null : cellValue(attributes, match[2], sharedStrings);
  }
  return cells;
}

/** A worksheet's rows that have cells, numbered as Excel shows them. */
export function readSheetRows(xml: string, sharedStrings: string[]): SheetRow[] {
  const rows: SheetRow[] = [];
  const pattern = new RegExp(`<${P}row\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${P}row>)`, 'g');
  for (const match of xml.matchAll(pattern)) {
    const declared = Number(attributesOf(match[1]).r);
    const number = Number.isInteger(declared) && declared > 0 ? declared : (rows[rows.length - 1]?.number ?? 0) + 1;
    const cells = match[2] === undefined ? [] : cellsOf(match[2], sharedStrings);
    if (cells.some(cell => cell !== null)) rows.push({ number, cells });
  }
  return rows;
}
