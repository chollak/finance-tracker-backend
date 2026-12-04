import { StatementWarning } from './statementOperation';
import { OperationWithoutId } from './operationIds';
import { findColumn } from './statementCells';
import { CellValue, SheetRow, WorkbookSheet } from './workbook';

/** How far down a sheet its header is looked for: TBC's is in row 6, Payme's in row 1. */
const HEADER_SEARCH_ROWS = 30;

/** What one row of a statement became. */
export type RowOutcome = { operation: OperationWithoutId } | { warning: StatementWarning } | 'skip';

/** The header row: the first of the sheet's first rows with a cell named as one of `names`. */
export function findHeaderRow(sheet: WorkbookSheet, names: readonly string[]): SheetRow | null {
  return sheet.rows.slice(0, HEADER_SEARCH_ROWS).find(row => findColumn(row.cells, names) >= 0) ?? null;
}

/** A row with no cell at all is not a row of the statement. */
export function isBlankRow(cells: CellValue[]): boolean {
  return cells.every(cell => cell === null || String(cell).trim() === '');
}

/** What a parser made of a sheet's rows, before the ids. */
export interface SheetParse {
  operations: OperationWithoutId[];
  warnings: StatementWarning[];
}

/** The outcomes of the rows, split. */
export function collectOutcomes(outcomes: RowOutcome[]): SheetParse {
  const operations = outcomes.flatMap(outcome => (outcome !== 'skip' && 'operation' in outcome ? [outcome.operation] : []));
  const warnings = outcomes.flatMap(outcome => (outcome !== 'skip' && 'warning' in outcome ? [outcome.warning] : []));
  return { operations, warnings };
}
