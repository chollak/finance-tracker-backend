import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { AppError, ValidationError } from '../../../shared/domain/errors/AppError';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { StatementUnreadableError } from '../domain/statementErrors';
import { ParsedReceipt, parseReceiptText, RECEIPT_TEXT_MAX_LENGTH } from '../domain/receipts/parseReceipt';

const logger = getLogger(LogCategory.TRANSACTION);

const FILE_NAME_MAX_LENGTH = 255;

/**
 * A bank's receipt as operations of a statement (#629): the phone reads the text of the PDF or the picture and sends
 * only the text; nothing is written — the review (#625) and the commit (#626) of a statement take the operations. The
 * log gets the bank and counts: the text holds names and cards (#269).
 */
export class ParseReceiptUseCase {
  execute(input: { body: unknown }): Result<ParsedReceipt, AppError> {
    const body = input.body;
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return ResultHelper.failure(new ValidationError('The body must be { text, fileName? }', 'body'));
    }
    const { text, fileName } = body as Record<string, unknown>;
    if (typeof text !== 'string' || text.trim() === '' || text.length > RECEIPT_TEXT_MAX_LENGTH) {
      return ResultHelper.failure(new ValidationError(`text must be the receipt's text, 1 to ${RECEIPT_TEXT_MAX_LENGTH} characters`, 'text'));
    }
    if (fileName !== undefined && fileName !== null && (typeof fileName !== 'string' || fileName.length > FILE_NAME_MAX_LENGTH)) {
      return ResultHelper.failure(new ValidationError(`fileName must be a name of at most ${FILE_NAME_MAX_LENGTH} characters`, 'fileName'));
    }
    const parsed = parseReceiptText(text, typeof fileName === 'string' ? fileName : '');
    if ('reason' in parsed) {
      logger.info('Receipt refused', { reason: parsed.reason, textLength: text.length });
      return ResultHelper.failure(new StatementUnreadableError(parsed.reason));
    }
    logger.info('Receipt parsed', { bank: parsed.bank, textLength: text.length, operations: parsed.operations.length });
    return ResultHelper.success(parsed);
  }
}
