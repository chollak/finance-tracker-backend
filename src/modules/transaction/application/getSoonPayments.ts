import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { AppError, StorageError } from '../../../shared/domain/errors/AppError';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { todayDateOnly } from '../../../shared/domain/dates/dateOnly';
import { TransactionRepository } from '../domain/transactionRepository';
import { findRegularPayments, regularLookbackStart, soonPayments, SoonPayment } from '../domain/regularPayments';

const logger = getLogger(LogCategory.TRANSACTION);

export interface SoonPaymentsView {
  /** Today, YYYY-MM-DD, in the user's zone: the day `daysAhead` counts from. */
  asOf: string;
  items: SoonPayment[];
}

/**
 * «Скоро» on Home of the Mini App (#789): the regular payments expected in the next days, found on the server by the
 * iOS app's rule (#719) from the last ~400 days of records. Only a view — nothing is kept or set up.
 */
export class GetSoonPaymentsUseCase {
  constructor(private repository: TransactionRepository, private now: () => Date = () => new Date()) {}

  async execute(userId: string): Promise<Result<SoonPaymentsView>> {
    const today = todayDateOnly(this.now());
    try {
      const records = await this.repository.getByUserIdAndDateRange(userId, regularLookbackStart(today), today);
      return ResultHelper.success({ asOf: today, items: soonPayments(findRegularPayments(records, today), today) });
    } catch (error) {
      if (error instanceof AppError) return ResultHelper.failure(error);
      logger.error('Failed to find the payments soon', error as Error);
      return ResultHelper.failure(new StorageError('Failed to find the payments soon'));
    }
  }
}
