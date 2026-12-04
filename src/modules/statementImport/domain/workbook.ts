/** What a cell of a spreadsheet holds once read: text, a number (dates are numbers in Excel), or nothing. */
export type CellValue = string | number | null;

export interface SheetRow {
  /** The row's number as Excel shows it, from 1. */
  number: number;
  /** The cells from column A; an empty cell is null in its place. */
  cells: CellValue[];
}

export interface WorkbookSheet {
  name: string;
  /**
   * Only rows that have a cell, in order. Read when asked, once: a statement is told by its sheet's name first, so the
   * other sheets of the file are never read.
   */
  rows(): SheetRow[];
}

/** A spreadsheet file reduced to what a statement parser needs (#624). */
export interface Workbook {
  /** The 1904 date system (old Mac Excel): a date number counts days from 1904-01-01, not 1899-12-30. */
  date1904: boolean;
  sheets: WorkbookSheet[];
}

/** Reads the bytes of a file into a workbook; throws StatementUnreadableError when they are not one. */
export interface WorkbookReader {
  read(bytes: Buffer): Workbook;
}
