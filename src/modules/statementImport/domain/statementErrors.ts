import { AppError } from '../../../shared/domain/errors/AppError';
import { StatementRefusalReason } from './statementOperation';

const MESSAGES: Record<StatementRefusalReason, string> = {
  not_xlsx: 'The file is not an Excel workbook (xlsx)',
  unknown_format: 'The file is neither a TBC card statement nor a Payme export, nor a receipt of Payme, Uzum or Alif',
  no_header: 'The statement has no header row with the expected columns',
  too_large: 'The file holds more than any statement: too many cells or too much to unpack',
  incomplete: 'The receipt is recognised, but its time, amount or card is not in the text',
};

/** The file is not a statement the server reads: 400, `context.reason` tells why (#624). The file's content is not quoted. */
export class StatementUnreadableError extends AppError {
  readonly code = 'STATEMENT_UNREADABLE';
  readonly statusCode = 400;

  constructor(readonly reason: StatementRefusalReason) {
    super(MESSAGES[reason], { reason });
  }
}
