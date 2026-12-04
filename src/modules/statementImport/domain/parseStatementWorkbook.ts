import { ParsedStatement, StatementRefusal, StatementSource } from './statementOperation';
import { findColumn, normalizeText } from './statementCells';
import { withExternalIds } from './operationIds';
import { findHeaderRow, SheetParse } from './sheetRows';
import { parseTbcSheet, TBC_ACTUAL_AMOUNT, TBC_SHEET_NAME } from './tbcStatement';
import { parsePaymeSheet, PAYME_CARD_COLUMNS, PAYME_SHEET_NAME } from './paymeStatement';
import { Workbook, WorkbookSheet } from './workbook';

/** The statements that are workbooks; a receipt (#629) is text, read by `receipts/parseReceipt.ts`. */
type WorkbookSource = Exclude<StatementSource, 'receipt'>;

interface Recognised {
  source: WorkbookSource;
  sheet: WorkbookSheet;
}

const PARSERS: Record<WorkbookSource, (sheet: WorkbookSheet, date1904: boolean) => SheetParse | null> = {
  tbc: parseTbcSheet,
  payme: parsePaymeSheet,
};

/** Which statement the workbook is, by its content: the sheet's name, else the columns only that statement has. */
function recognise(workbook: Workbook): Recognised | null {
  for (const sheet of workbook.sheets) {
    const name = normalizeText(sheet.name);
    if (name === TBC_SHEET_NAME) return { source: 'tbc', sheet };
    if (name === PAYME_SHEET_NAME) return { source: 'payme', sheet };
  }
  // Only a file whose sheet is not named as the bank names it is read sheet by sheet
  for (const sheet of workbook.sheets) {
    const rows = sheet.rows();
    if (findHeaderRow(rows, TBC_ACTUAL_AMOUNT)) return { source: 'tbc', sheet };
    const paymeHeader = findHeaderRow(rows, PAYME_CARD_COLUMNS);
    if (paymeHeader && PAYME_CARD_COLUMNS.every(column => findColumn(paymeHeader.cells, [column]) >= 0)) {
      return { source: 'payme', sheet };
    }
  }
  return null;
}

/**
 * A workbook as one list of statement operations (#624): a TBC card statement or a Payme export, told by the content,
 * not by the file's name. Rows it cannot read are warnings with their number; a workbook it does not know is refused.
 */
export function parseStatementWorkbook(workbook: Workbook): ParsedStatement | StatementRefusal {
  const recognised = recognise(workbook);
  if (!recognised) return { reason: 'unknown_format' };
  const parsed = PARSERS[recognised.source](recognised.sheet, workbook.date1904);
  if (!parsed) return { reason: 'no_header' };
  return { source: recognised.source, operations: withExternalIds(parsed.operations), warnings: parsed.warnings };
}
