import { StatementDirection, StatementOperationKind } from './statementOperation';
import {
  cardLast4Of, cellAt, cellText, cleanText, DateTimeParts, findColumn, normalizeText, occurredAtFromLocal, parseAmount,
  parseLocalDateTime, parseTimeOfDay, rawKeyOf, statusOf, toMinorUnits,
} from './statementCells';
import { kindOfWords } from './operationKind';
import { collectOutcomes, findHeaderRow, isBlankRow, RowOutcome, SheetParse } from './sheetRows';
import { CellValue, SheetRow, WorkbookSheet } from './workbook';

/**
 * A Payme export (#624): `<dates>.xlsx`, sheet «Filtered_Cheques», the columns in row 1, several cards in one file —
 * «Номер карты» (`446613******0455`), «Название карты». Times are local: «Дата платежа» `DD-MM-YYYY` and «Время платежа»
 * `HH:MM:SS` apart. Amounts are numbers in sums, kopecks too; «Тип операции» says «Списание» or «Поступление». Some
 * values end with a tab. The column names are those of the real file (PR #631, «Прогон на настоящих файлах»); the
 * neighbours after each are kept for a renamed column.
 */

export const PAYME_SHEET_NAME = 'filtered_cheques';
/** The columns that make a sheet Payme's when its name does not. */
export const PAYME_CARD_COLUMNS = ['номер карты', 'название карты'];

const COLUMNS = {
  date: ['дата платежа', 'дата', 'дата операции'],
  time: ['время платежа', 'время'],
  cardNumber: ['номер карты'],
  cardName: ['название карты'],
  /** «Списание» / «Поступление». */
  side: ['тип операции', 'тип'],
  amount: ['сумма платежа', 'сумма'],
  supplier: ['имя поставщика'],
  organisation: ['название организации поставщика'],
  /** «Получатель / Отправитель»: the other side of a transfer, several lines. */
  otherSide: ['получатель / отправитель', 'получатель/отправитель', 'получатель'],
  /** «Покупка», «Перевод средств с карты», «Выдача наличных»… — what the payment was. */
  comment: ['комментарий к платежу', 'комментарий'],
  category: ['категория'],
  status: ['состояние чека', 'статус'],
  terminal: ['терминал'],
} as const;

type Columns = { [name in keyof typeof COLUMNS]: number };

const OPERATION_CURRENCY = 'UZS';

/** The moment: the date cell, with the time cell when the date carries none. */
function momentOf(cells: CellValue[], columns: Columns, date1904: boolean): DateTimeParts | null {
  const date = parseLocalDateTime(cellAt(cells, columns.date), date1904);
  if (!date) return null;
  const time = parseTimeOfDay(cellAt(cells, columns.time));
  return time ? { ...date, ...time } : date;
}

/** «Списание» / «Поступление»; without the column, the sign. Null when the column says something else. */
function directionOf(cells: CellValue[], columns: Columns, value: number): StatementDirection | null {
  if (columns.side < 0) return value < 0 ? 'debit' : 'credit';
  const side = normalizeText(cellAt(cells, columns.side));
  if (/списан|расход/.test(side)) return 'debit';
  if (/поступ|зачисл|доход/.test(side)) return 'credit';
  return null;
}

/** «Перевод с карты» / «Перевод на карту» in «Имя поставщика»: Payme's name for a card-to-card transfer. */
const TRANSFER_SUPPLIER = /^перевод (с|на) карт/;

/**
 * A payment into the bank's deposit: the supplier «TBC DEPOSITS», the category «вклады» (#972). Payme writes «Оплата
 * услуг на терминалах…» for it, as for any payment, yet the money stays the user's — a move to the deposit account.
 */
const DEPOSIT_SUPPLIER = /\bdeposits?\b|депозит|вклад/;

/**
 * The kind by «Комментарий к платежу» — what the payment was — and only then by «Категория»: «Покупка» in the category
 * «перевод» is a purchase. A supplier «Перевод с карты» is a transfer first, whatever the comment: Payme writes
 * «Оплата услуг на терминалах, …» for the debit of a card-to-card transfer.
 */
function kindOf(cells: CellValue[], columns: Columns, direction: StatementDirection): StatementOperationKind {
  const supplier = normalizeText(cellAt(cells, columns.supplier));
  if (TRANSFER_SUPPLIER.test(supplier)) return 'card_transfer';
  if (DEPOSIT_SUPPLIER.test(`${supplier} ${normalizeText(cellAt(cells, columns.category))}`)) return 'deposit_transfer';
  const named =
    kindOfWords(cellText(cellAt(cells, columns.comment))) ?? kindOfWords(cellText(cellAt(cells, columns.category)));
  if (named) return named;
  return direction === 'debit' ? 'purchase' : 'other';
}

/** The cells a row's id is made of: what Payme wrote, not what the parser makes of it; not the state, which changes. */
function rawKey(cells: CellValue[], columns: Columns): string {
  const { date, time, cardNumber, side, amount, supplier, organisation, otherSide, terminal } = columns;
  return rawKeyOf(cells, [date, time, cardNumber, side, amount, supplier, organisation, otherSide, terminal]);
}

/** The shop («Имя поставщика», else its organisation); a transfer has none — the other side. */
function merchantOf(cells: CellValue[], columns: Columns): string {
  return (
    cleanText(cellAt(cells, columns.supplier)) ||
    cleanText(cellAt(cells, columns.organisation)) ||
    cleanText(cellAt(cells, columns.otherSide))
  );
}

function parseRow(row: SheetRow, columns: Columns, date1904: boolean): RowOutcome {
  const { cells } = row;
  if (isBlankRow(cells)) return 'skip';

  const moment = momentOf(cells, columns, date1904);
  if (!moment) return { warning: { row: row.number, code: 'no_date' } };

  const amount = parseAmount(cellAt(cells, columns.amount));
  if (!amount || amount.value === 0) return { warning: { row: row.number, code: 'no_amount' } };

  const direction = directionOf(cells, columns, amount.value);
  if (!direction) return { warning: { row: row.number, code: 'no_direction' } };

  const { status, statusLabel } = statusOf(cellAt(cells, columns.status));
  return {
    operation: {
      source: 'payme',
      rawKey: rawKey(cells, columns),
      // Only the last four digits leave the parser
      cardLast4: cardLast4Of(cellAt(cells, columns.cardNumber)) ?? cardLast4Of(cellAt(cells, columns.cardName)),
      occurredAt: occurredAtFromLocal(moment),
      amountMinor: toMinorUnits(amount.value),
      currency: OPERATION_CURRENCY,
      direction,
      kind: kindOf(cells, columns, direction),
      merchant: merchantOf(cells, columns),
      pending: status === 'pending',
      status,
      statusLabel,
    },
  };
}

/** The operations of a Payme sheet, or null when it has no header row. */
export function parsePaymeSheet(sheet: WorkbookSheet, date1904: boolean): SheetParse | null {
  const sheetRows = sheet.rows();
  const header = findHeaderRow(sheetRows, [...PAYME_CARD_COLUMNS, ...COLUMNS.amount]);
  if (!header) return null;
  const columns = Object.fromEntries(
    Object.entries(COLUMNS).map(([name, names]) => [name, findColumn(header.cells, names)]),
  ) as Columns;
  const rows = sheetRows.filter(row => row.number > header.number);
  return collectOutcomes(rows.map(row => parseRow(row, columns, date1904)));
}
