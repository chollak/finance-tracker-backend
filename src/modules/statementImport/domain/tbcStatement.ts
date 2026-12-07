import { StatementDirection, StatementOperationKind } from './statementOperation';
import {
  cardLast4Of, cellAt, cellText, cleanText, findColumn, normalizeText, occurredAtFromUtc, parseAmount, parseLocalDateTime,
  ParsedAmount, rawKeyOf, roundMajor, statusOf, toMinorUnits,
} from './statementCells';
import { kindOfWords } from './operationKind';
import { collectOutcomes, findHeaderRow, isBlankRow, RowOutcome, SheetParse } from './sheetRows';
import { OperationWithoutId } from './operationIds';
import { CellValue, SheetRow, WorkbookSheet } from './workbook';

/**
 * A TBC card statement (#624): `Statement.xlsx`, sheet «Card Statement». Rows 1–5 are the bank's header — «История
 * транзакций по карте **** **** **** NNNN» names the card — row 6 the columns, the last rows an empty one and a total.
 * Every cell is text: amounts as «1234.56 KZT», times as «DD.MM.YYYY HH:MM:SS» in UTC. The column names are those of
 * the real file (PR #631, «Прогон на настоящих файлах»); the neighbours after each are kept for a renamed column.
 */

export const TBC_SHEET_NAME = 'card statement';
/** The column only a TBC statement has: how its header is found and its file recognised. */
export const TBC_ACTUAL_AMOUNT = ['фактическая сумма'];

const COLUMNS = {
  bankId: ['id транзакции'],
  /** «Расходы» / «Доходы». */
  side: ['тип операции'],
  /** «Транзакция по карте», «Перевод между своими картами», «Снятие наличных»… */
  transactionType: ['transactiontype', 'тип транзакции'],
  amount: ['сумма транзакции', 'сумма операции'],
  actual: TBC_ACTUAL_AMOUNT,
  /** Not «Дата обработки»: it is often empty and is not the moment of the operation. */
  date: ['дата/время транзакции', 'дата и время транзакции', 'дата транзакции', 'дата операции'],
  recipient: ['имя получателя'],
  sender: ['имя отправителя'],
  company: ['компания', 'мерчант'],
  status: ['статус', 'статус транзакции'],
  card: ['номер карты'],
} as const;

type Columns = { [name in keyof typeof COLUMNS]: number };

const OPERATION_CURRENCY = 'UZS';

/** The card named above the header («История транзакций по карте **** **** **** 0042»): its last four digits. */
function cardAboveHeader(rows: SheetRow[], header: SheetRow): string | null {
  for (const row of rows) {
    if (row.number >= header.number) break;
    const masked = row.cells.find(cell => /[*xх•]{2,}/i.test(cellText(cell)) && cardLast4Of(cell));
    if (masked !== undefined) return cardLast4Of(masked);
  }
  return null;
}

/**
 * A row of the operations, not the empty one or the total under them: it has an id, a time or a type. A row with
 * only amounts is the total.
 */
function isOperationRow(cells: CellValue[], columns: Columns): boolean {
  if (isBlankRow(cells)) return false;
  return [columns.bankId, columns.date, columns.side, columns.transactionType].some(column => cellText(cellAt(cells, column)) !== '');
}

/** The purchase currency: the code in «Сумма транзакции» («5000.00 KZT»). */
function purchaseCurrency(amount: ParsedAmount | null): string | null {
  return amount?.currency ?? null;
}

/**
 * The sum to write: «Фактическая сумма»; a row without it yet (often «Ожидается») takes «Сумма транзакции» when that is
 * in sums already — a purchase in another currency has no sum before the bank converts it.
 */
function amountInSums(actual: ParsedAmount | null, amount: ParsedAmount | null): number | null {
  if (actual && actual.value !== 0 && (actual.currency === null || actual.currency === OPERATION_CURRENCY)) return actual.value;
  const currency = purchaseCurrency(amount);
  if (amount && amount.value !== 0 && (currency === null || currency === OPERATION_CURRENCY)) return amount.value;
  return null;
}

/** «Расходы» / «Доходы»; without the column, the sign of the sum. Null when the column says something else. */
function directionOf(cells: CellValue[], columns: Columns, sums: number): StatementDirection | null {
  if (columns.side < 0) return sums < 0 ? 'debit' : 'credit';
  const side = normalizeText(cellAt(cells, columns.side));
  if (/расход|списан/.test(side)) return 'debit';
  if (/доход|поступ|зачисл/.test(side)) return 'credit';
  return null;
}

function kindOf(cells: CellValue[], columns: Columns, direction: StatementDirection): StatementOperationKind {
  // A type the parser does not know is asked about; without the column a spending is a purchase
  if (columns.transactionType >= 0) return kindOfWords(cellText(cellAt(cells, columns.transactionType))) ?? 'other';
  return direction === 'debit' ? 'purchase' : 'other';
}

/** The shop («Компания»); a transfer has none — the person it went to or came from. */
function merchantOf(cells: CellValue[], columns: Columns, direction: StatementDirection): string {
  const company = cleanText(cellAt(cells, columns.company));
  const recipient = cleanText(cellAt(cells, columns.recipient));
  const sender = cleanText(cellAt(cells, columns.sender));
  return company || (direction === 'debit' ? recipient || sender : sender || recipient);
}

/** «Завершено», «Ожидается» or another word (#624 review: declined and cancelled rows are flagged, not dropped). */
function stateOf(cells: CellValue[], columns: Columns): Pick<OperationWithoutId, 'pending' | 'status' | 'statusLabel'> {
  const { status, statusLabel } = statusOf(cellAt(cells, columns.status));
  return { pending: status === 'pending', status, statusLabel };
}

/**
 * The cells a row without «ID транзакции» is known by (#632): what TBC wrote, not what the parser reads into it (as
 * Payme's); not the state or «Фактическая сумма», which a pending row gets once posted — unless it is the only sum.
 */
function rawKey(cells: CellValue[], columns: Columns, cardLast4: string | null): string {
  const { date, side, transactionType, amount, actual, company, recipient, sender, card } = columns;
  const sum = amount >= 0 ? amount : actual;
  return JSON.stringify([cardLast4, rawKeyOf(cells, [date, side, transactionType, sum, company, recipient, sender, card])]);
}

function parseRow(row: SheetRow, columns: Columns, date1904: boolean, cardLast4: string | null): RowOutcome {
  const { cells } = row;
  if (!isOperationRow(cells, columns)) return 'skip';

  const time = parseLocalDateTime(cellAt(cells, columns.date), date1904);
  if (!time) return { warning: { row: row.number, code: 'no_date' } };

  const amount = parseAmount(cellAt(cells, columns.amount));
  const sums = amountInSums(parseAmount(cellAt(cells, columns.actual)), amount);
  if (sums === null) return { warning: { row: row.number, code: 'no_amount' } };

  const direction = directionOf(cells, columns, sums);
  if (!direction) return { warning: { row: row.number, code: 'no_direction' } };

  const currency = purchaseCurrency(amount);
  const foreign = currency !== null && currency !== OPERATION_CURRENCY && amount !== null && amount.value !== 0;
  const bankId = cellText(cellAt(cells, columns.bankId));
  const operation: OperationWithoutId = {
    source: 'tbc',
    ...(bankId ? { bankId } : { rawKey: rawKey(cells, columns, cardLast4) }),
    cardLast4: cardLast4Of(cellAt(cells, columns.card)) ?? cardLast4,
    occurredAt: occurredAtFromUtc(time),
    amountMinor: toMinorUnits(sums),
    currency: OPERATION_CURRENCY,
    ...(foreign && { originalAmount: roundMajor(amount.value), originalCurrency: currency }),
    direction,
    kind: kindOf(cells, columns, direction),
    merchant: merchantOf(cells, columns, direction),
    ...stateOf(cells, columns),
  };
  return { operation };
}

/** The operations of a TBC sheet, or null when it has no header row. */
export function parseTbcSheet(sheet: WorkbookSheet, date1904: boolean): SheetParse | null {
  const sheetRows = sheet.rows();
  const header = findHeaderRow(sheetRows, TBC_ACTUAL_AMOUNT);
  if (!header) return null;
  const columns = Object.fromEntries(
    Object.entries(COLUMNS).map(([name, names]) => [name, findColumn(header.cells, names)]),
  ) as Columns;
  const cardLast4 = cardAboveHeader(sheetRows, header);
  const rows = sheetRows.filter(row => row.number > header.number);
  return collectOutcomes(rows.map(row => parseRow(row, columns, date1904, cardLast4)));
}
