import { Transaction } from '../domain/transactionEntity';
import { TransactionRepository } from '../domain/transactionRepository';
import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { ValidationError, NotFoundError, StorageError } from '../../../shared/domain/errors/AppError';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { TransactionSemanticType } from '../domain/transactionSemanticType';
import { CategoryResolver } from '../domain/categoryResolver';
import { resolveCategoryForUpdate } from './resolveCategoryForUpdate';
import { AccountResolver } from '../domain/accountResolver';
import { resolveAccountForUpdate } from './resolveAccountForUpdate';
import { CategoryLessons } from '../domain/categoryLessons';
import { teachCategoryCorrection } from './teachCategoryCorrection';
import { changesRecord, isConfirmation, RecordEdit } from '../domain/recordEdit';
import { fieldsForUpdate } from './fieldsForUpdate';
import { EditConflict, EditField, EditValues, missingExpected, planGroupedEdit } from '../domain/editGroups';
import { parseExpected } from './expectedEdit';
import { KeyedQueue } from '../../../shared/application/concurrency/keyedQueue';

const logger = getLogger(LogCategory.TRANSACTION);

export interface UpdateTransactionRequest {
  id: string;
  /** Legacy amount in сум; converted to amountMinor (FT-097). */
  amount?: number;
  amountMinor?: number;
  /** Legacy: old id, name or alias; resolved to categoryId (FT-099). */
  category?: string;
  categoryId?: string;
  /** Move the record to another of the user's visible accounts (FT-101). */
  accountId?: string;
  /** Only together with accountId: the record's currency must be the new account's (FT-103). */
  currency?: 'UZS' | 'USD';
  /** Checked and trimmed as in POST; `null` clears the note (FT-249, #210). */
  description?: string | null;
  date?: string;
  type?: 'income' | 'expense';
  semanticType?: TransactionSemanticType;
  needsReview?: boolean;
  /** Checked and trimmed as the note; `null`, empty or blank clears the merchant (#210). */
  merchant?: string | null;
}

/** The answer to an edit with `expected` (#480): the record as it is now, and the groups changed elsewhere. */
export interface CheckedEditResult {
  record: Transaction;
  conflicts: EditConflict[];
}

/** The request's fields of each edit field, as the request sends them: `amount` is the old way to send `amountMinor`. */
const REQUEST_FIELDS: Record<EditField, Array<keyof UpdateTransactionRequest>> = {
  amountMinor: ['amount', 'amountMinor'],
  currency: ['currency'],
  accountId: ['accountId'],
  type: ['type'],
  semanticType: ['semanticType'],
  categoryId: ['categoryId'],
  needsReview: ['needsReview'],
  description: ['description'],
  merchant: ['merchant'],
  date: ['date'],
};

export class UpdateTransactionUseCase {
  constructor(
    private repository: TransactionRepository,
    private categoryResolver?: CategoryResolver,
    private accountResolver?: AccountResolver,
    private categoryLessons?: CategoryLessons,
    /** Edits of one record one after another (#491): shared by every update use case of the module. */
    private recordEdits: KeyedQueue = new KeyedQueue()
  ) {}

  /**
   * An edit made over values the client saw (#480, ios-offline-sync.md, section 4): each group of fields it sends is
   * written only if the record still holds what `expected` says, or already holds the new values; a group changed
   * elsewhere stays whole and comes back in `conflicts`. What is written goes the way of `execute` — resolvers, the
   * no-op check of FT-248, the lesson of FT-184 — so a category not written teaches nothing.
   */
  executeChecked(request: UpdateTransactionRequest, rawExpected: unknown): Promise<Result<CheckedEditResult>> {
    // Checked and written in one turn of the record's queue: an edit of the Mini App cannot land between (#491)
    return this.recordEdits.run(request.id?.trim() ?? '', () => this.checkedEdit(request, rawExpected));
  }

  execute(request: UpdateTransactionRequest): Promise<Result<Transaction>> {
    return this.recordEdits.run(request.id?.trim() ?? '', () => this.edit(request));
  }

  private async checkedEdit(request: UpdateTransactionRequest, rawExpected: unknown): Promise<Result<CheckedEditResult>> {
    if (!request.id?.trim()) return ResultHelper.failure(new ValidationError('Transaction ID is required'));
    const fields = fieldsForUpdate(request);
    if (!fields.success) return ResultHelper.failure(fields.error);
    if (request.category !== undefined) {
      return ResultHelper.failure(new ValidationError('With expected, a category is sent as categoryId', 'category'));
    }
    const expected = parseExpected(rawExpected);
    if (!expected.success) return ResultHelper.failure(expected.error);

    // Checked as `execute` checks them: the note and the merchant trimmed, none as ''
    const sent: EditValues = {
      ...fields.data,
      currency: request.currency,
      accountId: request.accountId,
      categoryId: request.categoryId,
    };
    const defined = Object.fromEntries(Object.entries(sent).filter(([, value]) => value !== undefined)) as EditValues;
    const missing = missingExpected(defined, expected.data);
    if (missing.length > 0) {
      return ResultHelper.failure(new ValidationError(
        `expected must carry every field of the groups the edit changes; missing: ${missing.join(', ')}`, 'expected'
      ));
    }

    try {
      const existing = await this.repository.findById(request.id.trim());
      if (!existing) return ResultHelper.failure(new NotFoundError('Transaction', request.id));

      const plan = planGroupedEdit(existing, defined, expected.data);
      const written: UpdateTransactionRequest = { id: request.id };
      for (const field of plan.write) {
        for (const key of REQUEST_FIELDS[field]) {
          if (request[key] !== undefined) Object.assign(written, { [key]: request[key] });
        }
      }
      if (plan.conflicts.length > 0) {
        logger.info('Transaction edit met changes made elsewhere', {
          transactionId: request.id, conflicts: plan.conflicts.map(conflict => conflict.field),
        });
      }
      if (Object.keys(written).length === 1) return ResultHelper.success({ record: existing, conflicts: plan.conflicts });

      const updated = await this.edit(written);
      if (!updated.success) return ResultHelper.failure(updated.error);
      return ResultHelper.success({ record: updated.data, conflicts: plan.conflicts });
    } catch (error) {
      logger.error('Error updating transaction over expected values', error as Error, { transactionId: request.id });
      return ResultHelper.failure(new StorageError('Failed to update transaction'));
    }
  }

  private async edit(request: UpdateTransactionRequest): Promise<Result<Transaction>> {
    const { id } = request;

    // Validate ID
    if (!id?.trim()) {
      return ResultHelper.failure(new ValidationError('Transaction ID is required'));
    }

    // The same check as the learning update (#229), before the record is read
    const fields = fieldsForUpdate(request);
    if (!fields.success) return ResultHelper.failure(fields.error);

    try {
      // Check if transaction exists
      const existing = await this.repository.findById(id.trim());
      if (!existing) {
        return ResultHelper.failure(new NotFoundError('Transaction', id));
      }

      const categoryResult = await resolveCategoryForUpdate(this.categoryResolver, existing, request);
      if (!categoryResult.success) {
        return ResultHelper.failure(categoryResult.error);
      }

      const moved = await resolveAccountForUpdate(this.accountResolver, existing, request);
      if (!moved.success) return ResultHelper.failure(moved.error);
      const { accountId, currency } = moved.data;

      const edit: RecordEdit = { ...fields.data, categoryId: categoryResult.data?.id, accountId, currency };
      // Nothing changes («?» confirmed with the same category): no write, so updatedAt stays, and nothing to learn
      if (!changesRecord(existing, edit)) {
        logger.debug('Transaction update changes nothing', { transactionId: id });
        return ResultHelper.success(existing);
      }

      // Only «Нужно проверить» taken off: written, updatedAt kept, nothing to learn (#681)
      if (isConfirmation(existing, edit)) {
        logger.info('Transaction confirmed', { transactionId: id });
        return ResultHelper.success(await this.repository.update(id.trim(), { needsReview: false }, { keepUpdatedAt: true }));
      }

      const updatedTransaction = await this.repository.update(id.trim(), edit);
      const { repository, categoryResolver, accountResolver, categoryLessons } = this;
      await teachCategoryCorrection(
        { repository, categoryResolver, accountResolver, categoryLessons }, existing, request, categoryResult.data
      );

      logger.info('Transaction updated', { transactionId: id });
      return ResultHelper.success(updatedTransaction);
    } catch (error) {
      logger.error('Error updating transaction', error as Error, { transactionId: id });
      return ResultHelper.failure(
        new StorageError('Failed to update transaction')
      );
    }
  }
}
