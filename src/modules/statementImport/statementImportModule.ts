import { ParseStatementUseCase } from './application/parseStatement';
import { WorkbookReader } from './domain/workbook';
import { XlsxWorkbookReader } from './infrastructure/xlsxWorkbookReader';

/**
 * Bank statements (#449): a TBC card statement or a Payme export read into one list of operations (#624). Matching
 * them with the records (#625) and writing what is missing (#626) come next; this module reads files and writes nothing.
 */
export class StatementImportModule {
  private parseStatement: ParseStatementUseCase;

  constructor(reader: WorkbookReader) {
    this.parseStatement = new ParseStatementUseCase(reader);
  }

  static create(): StatementImportModule {
    return new StatementImportModule(new XlsxWorkbookReader());
  }

  getParseStatementUseCase(): ParseStatementUseCase {
    return this.parseStatement;
  }
}
