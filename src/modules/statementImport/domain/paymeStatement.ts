import { StatementDirection, StatementOperationKind } from './statementOperation';
import {
  cardLast4Of, cellAt, cellText, findColumn, normalizeText, occurredAtFromLocal, parseAmount, parseLocalDateTime, toMinorUnits,
} from './statementCells';
import { kindOfWords } from './operationKind';
import { collectOutcomes, findHeaderRow, isBlankRow, RowOutcome, SheetParse } from './sheetRows';
import { CellValue, SheetRow, WorkbookSheet } from './workbook';

/**
 * A Payme export (#624): `<dates>.xlsx`, sheet «Filtered_Cheques», several cards in one file — «Номер карты»,
 * «Название карты» (#449). Times are local, amounts whole sums. «Списание» and «Поступление» are read both as values of
 * a type column and as two amount columns: the parser was written without a real export in the repository.
 */

export const PAYME_SHEET_NAME = 'filtered_cheques';
/** The columns that make a sheet Payme's when its name does not. */
export const PAYME_CARD_COLUMNS = ['номер карты', 'название карты'];

const COLUMNS = {
  date: ['дата', 'дата и время', 'дата операции', 'время', 'дата платежа'],
  cardNumber: ['номер карты'],
  cardName: ['название карты'],
  type: ['тип', 'тип операции', 'операция', 'тип транзакции'],
  debit: ['списание'],
  credit: ['поступление'],
  amount: ['сумма', 'сумма операции', 'сумма платежа'],
  merchant: ['получатель', 'мерчант', 'поставщик', 'организация', 'название'],
  description: ['описание', 'назначение', 'комментарий', 'детали', 'услуга'],
  status: ['статус'],
} as const;

type Columns = { [name in keyof typeof COLUMNS]: number };

const OPERATION_CURRENCY = 'UZS';

/** The direction and the amount: two amount columns, or one with a type, or one signed. */
function directedAmount(cells: CellValue[], columns: Columns): { direction: StatementDirection; value: number } | null | 'no_direction' {
  const debit = parseAmount(cellAt(cells, columns.debit));
  if (debit && debit.value !== 0) return { direction: 'debit', value: debit.value };
  const credit = parseAmount(cellAt(cells, columns.credit));
  if (credit && credit.value !== 0) return { direction: 'credit', value: credit.value };

  const amount = parseAmount(cellAt(cells, columns.amount));
  if (!amount || amount.value === 0) return null;
  const type = normalizeText(cellAt(cells, columns.type));
  if (/списан/.test(type)) return { direction: 'debit', value: amount.value };
  if (/поступ|зачисл/.test(type)) return { direction: 'credit', value: amount.value };
  if (amount.value < 0) return { direction: 'debit', value: amount.value };
  // A positive amount without a type says nothing of where the money went
  return columns.type >= 0 ? 'no_direction' : { direction: 'credit', value: amount.value };
}

function kindOf(cells: CellValue[], columns: Columns, direction: StatementDirection): StatementOperationKind {
  const named = kindOfWords(cellText(cellAt(cells, columns.description)), cellText(cellAt(cells, columns.merchant)));
  if (named) return named;
  return direction === 'debit' ? 'purchase' : 'other';
}

function parseRow(row: SheetRow, columns: Columns, date1904: boolean): RowOutcome {
  const { cells } = row;
  if (isBlankRow(cells)) return 'skip';

  const time = parseLocalDateTime(cellAt(cells, columns.date), date1904);
  if (!time) return { warning: { row: row.number, code: 'no_date' } };

  const amount = directedAmount(cells, columns);
  if (amount === null) return { warning: { row: row.number, code: 'no_amount' } };
  if (amount === 'no_direction') return { warning: { row: row.number, code: 'no_direction' } };

  const merchant = cellText(cellAt(cells, columns.merchant)) || cellText(cellAt(cells, columns.description));
  return {
    operation: {
      source: 'payme',
      // Only the last four digits leave the parser: the file has the card's masked number, maybe more of it
      cardLast4: cardLast4Of(cellAt(cells, columns.cardNumber)) ?? cardLast4Of(cellAt(cells, columns.cardName)),
      occurredAt: occurredAtFromLocal(time),
      amountMinor: toMinorUnits(amount.value),
      currency: OPERATION_CURRENCY,
      direction: amount.direction,
      kind: kindOf(cells, columns, amount.direction),
      merchant,
      pending: /^ожида/.test(normalizeText(cellAt(cells, columns.status))),
    },
  };
}

/** The operations of a Payme sheet, or null when it has no header row. */
export function parsePaymeSheet(sheet: WorkbookSheet, date1904: boolean): SheetParse | null {
  const header = findHeaderRow(sheet, [...PAYME_CARD_COLUMNS, ...COLUMNS.amount, ...COLUMNS.debit]);
  if (!header) return null;
  const columns = Object.fromEntries(
    Object.entries(COLUMNS).map(([name, names]) => [name, findColumn(header.cells, names)]),
  ) as Columns;
  const rows = sheet.rows.filter(row => row.number > header.number);
  return collectOutcomes(rows.map(row => parseRow(row, columns, date1904)));
}
