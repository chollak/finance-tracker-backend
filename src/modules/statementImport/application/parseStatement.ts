import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { AppError } from '../../../shared/domain/errors/AppError';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { parseStatementWorkbook } from '../domain/parseStatementWorkbook';
import { StatementUnreadableError } from '../domain/statementErrors';
import { ParsedStatement } from '../domain/statementOperation';
import { WorkbookReader } from '../domain/workbook';

const logger = getLogger(LogCategory.TRANSACTION);

/**
 * A statement file as operations (#624): read, recognised, parsed — nothing is written. The log gets counts only: an
 * operation's amount, shop or card never reaches it (#269).
 */
export class ParseStatementUseCase {
  constructor(private reader: WorkbookReader) {}

  execute(input: { bytes: Buffer }): Result<ParsedStatement, AppError> {
    try {
      const parsed = parseStatementWorkbook(this.reader.read(input.bytes));
      if (!('operations' in parsed)) {
        logger.info('Statement refused', { reason: parsed.reason, bytes: input.bytes.length });
        return ResultHelper.failure(new StatementUnreadableError(parsed.reason));
      }
      logger.info('Statement parsed', {
        source: parsed.source,
        bytes: input.bytes.length,
        operations: parsed.operations.length,
        pending: parsed.operations.filter(op => op.pending).length,
        warnings: parsed.warnings.length,
      });
      return ResultHelper.success(parsed);
    } catch (error) {
      if (error instanceof StatementUnreadableError) {
        logger.info('Statement refused', { reason: error.reason, bytes: input.bytes.length });
        return ResultHelper.failure(error);
      }
      throw error;
    }
  }
}
