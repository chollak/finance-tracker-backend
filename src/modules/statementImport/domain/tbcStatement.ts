import { StatementDirection, StatementOperationKind, StatementWarningCode } from './statementOperation';
import {
  cardLast4Of, cellAt, cellText, findColumn, normalizeText, occurredAtFromUtc, parseAmount, parseLocalDateTime,
  ParsedAmount, roundMajor, toMinorUnits,
} from './statementCells';
import { kindOfWords } from './operationKind';
import { collectOutcomes, findHeaderRow, isBlankRow, RowOutcome, SheetParse } from './sheetRows';
import { OperationWithoutId } from './operationIds';
import { CellValue, SheetRow, WorkbookSheet } from './workbook';

/**
 * A TBC card statement (#624): `Statement.xlsx`, sheet «Card Statement», the header in row 6 (#449). Times are UTC;
 * «Фактическая сумма» is what left the card in sums and is what is written, «Сумма транзакции» is in the currency of
 * the purchase. The header names below are those of #449 and the likely neighbours of each: the parser was written
 * without a real statement in the repository.
 */

export const TBC_SHEET_NAME = 'card statement';
/** The column only a TBC statement has: how its header is found and its file recognised. */
export const TBC_ACTUAL_AMOUNT = ['фактическая сумма'];

const COLUMNS = {
  date: ['дата транзакции', 'дата операции', 'дата и время транзакции', 'дата и время', 'дата'],
  postedDate: ['дата обработки', 'дата проведения', 'дата списания'],
  description: ['описание', 'описание операции', 'детали', 'детали операции', 'назначение платежа', 'место операции', 'мерчант'],
  type: ['тип транзакции', 'тип операции', 'тип'],
  amount: ['сумма транзакции', 'сумма операции', 'сумма'],
  currency: ['валюта транзакции', 'валюта операции', 'валюта'],
  actual: TBC_ACTUAL_AMOUNT,
  status: ['статус', 'статус транзакции', 'статус операции'],
  card: ['номер карты', 'карта'],
} as const;

type Columns = { [name in keyof typeof COLUMNS]: number };

const OPERATION_CURRENCY = 'UZS';
const PENDING = /^ожида/;

/** The card named above the header (`Карта | 4400 00** **** 0042`): a masked number, its last four digits. */
function cardAboveHeader(rows: SheetRow[], header: SheetRow): string | null {
  for (const row of rows) {
    if (row.number >= header.number) break;
    const masked = row.cells.find(cell => /[*xх•]{2,}/i.test(cellText(cell)) && cardLast4Of(cell));
    if (masked !== undefined) return cardLast4Of(masked);
  }
  return null;
}

function isPending(cells: CellValue[], columns: Columns): boolean {
  if (PENDING.test(normalizeText(cellAt(cells, columns.status)))) return true;
  return cells.some(cell => normalizeText(cell) === 'ожидается');
}

/** The purchase currency: its own column, or a code written in the amount cell. */
function purchaseCurrency(cells: CellValue[], columns: Columns, amount: ParsedAmount | null): string | null {
  const column = cellText(cellAt(cells, columns.currency)).toUpperCase();
  if (/^[A-Z]{3}$/.test(column)) return column;
  return amount?.currency ?? null;
}

/**
 * The sum to write: «Фактическая сумма»; a row without it yet (often «Ожидается») takes «Сумма транзакции» when that is
 * in sums already — a purchase in another currency has no sum before the bank converts it.
 */
function amountInSums(actual: ParsedAmount | null, amount: ParsedAmount | null, currency: string | null): number | null {
  if (actual && actual.value !== 0) return actual.value;
  if (amount && amount.value !== 0 && (currency === null || currency === OPERATION_CURRENCY)) return amount.value;
  return null;
}

function kindOf(cells: CellValue[], columns: Columns, direction: StatementDirection): StatementOperationKind {
  const type = cellText(cellAt(cells, columns.type));
  const description = cellText(cellAt(cells, columns.description));
  const named = kindOfWords(type, description);
  if (named) return named;
  // A type the parser does not know (a cash withdrawal, a fee) is asked about; without a type column a spending is a purchase
  if (columns.type >= 0) return 'other';
  return direction === 'debit' ? 'purchase' : 'other';
}

function warning(row: SheetRow, code: StatementWarningCode): RowOutcome {
  return { warning: { row: row.number, code } };
}

function parseRow(row: SheetRow, columns: Columns, date1904: boolean, cardLast4: string | null): RowOutcome {
  const { cells } = row;
  if (isBlankRow(cells)) return 'skip';

  const time = parseLocalDateTime(cellAt(cells, columns.date), date1904) ?? parseLocalDateTime(cellAt(cells, columns.postedDate), date1904);
  if (!time) return warning(row, 'no_date');

  const amount = parseAmount(cellAt(cells, columns.amount));
  const currency = purchaseCurrency(cells, columns, amount);
  const sums = amountInSums(parseAmount(cellAt(cells, columns.actual)), amount, currency);
  if (sums === null) return warning(row, 'no_amount');

  const direction: StatementDirection = sums < 0 ? 'debit' : 'credit';
  const foreign = currency !== null && currency !== OPERATION_CURRENCY && amount !== null && amount.value !== 0;
  const operation: OperationWithoutId = {
    source: 'tbc',
    cardLast4: cardLast4Of(cellAt(cells, columns.card)) ?? cardLast4,
    occurredAt: occurredAtFromUtc(time),
    amountMinor: toMinorUnits(sums),
    currency: OPERATION_CURRENCY,
    ...(foreign && { originalAmount: roundMajor(amount.value), originalCurrency: currency }),
    direction,
    kind: kindOf(cells, columns, direction),
    merchant: cellText(cellAt(cells, columns.description)),
    pending: isPending(cells, columns),
  };
  return { operation };
}

/** The operations of a TBC sheet, or null when it has no header row. */
export function parseTbcSheet(sheet: WorkbookSheet, date1904: boolean): SheetParse | null {
  const header = findHeaderRow(sheet, TBC_ACTUAL_AMOUNT);
  if (!header) return null;
  const columns = Object.fromEntries(
    Object.entries(COLUMNS).map(([name, names]) => [name, findColumn(header.cells, names)]),
  ) as Columns;
  const cardLast4 = cardAboveHeader(sheet.rows, header);
  const rows = sheet.rows.filter(row => row.number > header.number);
  return collectOutcomes(rows.map(row => parseRow(row, columns, date1904, cardLast4)));
}
