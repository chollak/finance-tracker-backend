import { ParseStatementUseCase } from './application/parseStatement';
import { ReviewStatementUseCase } from './application/reviewStatement';
import { NO_STATEMENT_LINKS, StatementLinks, StatementReviewSources } from './domain/reviewSources';
import { WorkbookReader } from './domain/workbook';
import { XlsxWorkbookReader } from './infrastructure/xlsxWorkbookReader';

/**
 * Bank statements (#449): a TBC card statement or a Payme export read into one list of operations (#624). Matching
 * them with the records (#625) and writing what is missing (#626) come next; this module reads files and writes nothing.
 */
export class StatementImportModule {
  private parseStatement: ParseStatementUseCase;
  private reviewSources?: StatementReviewSources;
  private links: StatementLinks = NO_STATEMENT_LINKS;

  constructor(reader: WorkbookReader) {
    this.parseStatement = new ParseStatementUseCase(reader);
  }

  static create(): StatementImportModule {
    return new StatementImportModule(new XlsxWorkbookReader());
  }

  getParseStatementUseCase(): ParseStatementUseCase {
    return this.parseStatement;
  }

  /** The review (#625) reads accounts, records, moves, categories and learned merchants; wired by createModules(). */
  setReviewSources(sources: StatementReviewSources): void {
    this.reviewSources = sources;
  }

  /** What earlier commits of a statement wrote (#626); until wired, nothing is linked. */
  setStatementLinks(links: StatementLinks): void {
    this.links = links;
  }

  /** The review of a statement (#625); undefined until its sources are wired. */
  getReviewStatementUseCase(): ReviewStatementUseCase | undefined {
    // Read on every review, not when the routes are built: links wired later are not missed
    const links: StatementLinks = { linksOf: (userId, externalIds) => this.links.linksOf(userId, externalIds) };
    return this.reviewSources ? new ReviewStatementUseCase(this.reviewSources, links) : undefined;
  }
}
