import { ValidationError } from '../../domain/errors/AppError';
import { Result, ResultHelper } from '../../domain/types/Result';
import {
  isTransactionSemanticType,
  TransactionSemanticType,
  TRANSACTION_SEMANTIC_TYPES,
} from '../../../modules/transaction/domain/transactionSemanticType';
import { resolveAmountMinor } from '../../domain/money/money';

/** Largest amount of one record: 1 000 000 000 сум (or dollars), in minor units. */
export const MAX_RECORD_AMOUNT_MINOR = 100_000_000_000;

/**
 * The longest note of a record: what `POST` and an edit accept, and what a note written from a phrase is cut to (#299)
 * — a record with a longer one could not be edited.
 */
export const MAX_NOTE_LENGTH = 500;

/** The note cut to `MAX_NOTE_LENGTH`, never in the middle of a character of two UTF-16 units. */
export function noteWithinLimit(note: string): string {
  if (note.length <= MAX_NOTE_LENGTH) return note;
  const cut = note.substring(0, MAX_NOTE_LENGTH);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/**
 * Common validation utilities
 */
export class Validators {
  static required(value: unknown, fieldName: string): Result<unknown, ValidationError> {
    if (value === null || value === undefined || value === '') {
      return ResultHelper.failure(new ValidationError(`${fieldName} is required`, fieldName));
    }
    return ResultHelper.success(value);
  }

  static string(value: unknown, fieldName: string): Result<string, ValidationError> {
    if (typeof value !== 'string') {
      return ResultHelper.failure(new ValidationError(`${fieldName} must be a string`, fieldName));
    }
    return ResultHelper.success(value);
  }

  static number(value: unknown, fieldName: string): Result<number, ValidationError> {
    const num = Number(value);
    if (isNaN(num)) {
      return ResultHelper.failure(new ValidationError(`${fieldName} must be a number`, fieldName));
    }
    return ResultHelper.success(num);
  }

  static positiveNumber(value: unknown, fieldName: string): Result<number, ValidationError> {
    const numberResult = this.number(value, fieldName);
    if (!numberResult.success) return numberResult;

    if (numberResult.data <= 0) {
      return ResultHelper.failure(new ValidationError(`${fieldName} must be positive`, fieldName));
    }
    return numberResult;
  }

  static minLength(value: string, min: number, fieldName: string): Result<string, ValidationError> {
    if (value.length < min) {
      return ResultHelper.failure(
        new ValidationError(`${fieldName} must be at least ${min} characters`, fieldName)
      );
    }
    return ResultHelper.success(value);
  }

  static maxLength(value: string, max: number, fieldName: string): Result<string, ValidationError> {
    if (value.length > max) {
      return ResultHelper.failure(
        new ValidationError(`${fieldName} must be no more than ${max} characters`, fieldName)
      );
    }
    return ResultHelper.success(value);
  }

  static oneOf<T>(value: unknown, allowedValues: readonly T[], fieldName: string): Result<T, ValidationError> {
    if (!allowedValues.includes(value as T)) {
      return ResultHelper.failure(
        new ValidationError(
          `${fieldName} must be one of: ${allowedValues.join(', ')}`, 
          fieldName
        )
      );
    }
    return ResultHelper.success(value as T);
  }

  static dateString(value: unknown, fieldName: string): Result<string, ValidationError> {
    const stringResult = this.string(value, fieldName);
    if (!stringResult.success) return stringResult;

    const date = new Date(stringResult.data);
    if (isNaN(date.getTime())) {
      return ResultHelper.failure(new ValidationError(`${fieldName} must be a valid date`, fieldName));
    }
    return stringResult;
  }

  static amount(value: unknown): Result<number, ValidationError> {
    const numberResult = this.number(value, 'amount');
    if (!numberResult.success) return numberResult;

    if (numberResult.data < 0.01) {
      return ResultHelper.failure(
        new ValidationError(`Amount must be at least 0.01`, 'amount')
      );
    }

    if (numberResult.data > 1000000000) {
      return ResultHelper.failure(
        new ValidationError(`Amount must be no more than 1,000,000,000`, 'amount')
      );
    }

    return numberResult;
  }

  /**
   * The amount of a record in integer minor units, from the new `amountMinor` or the legacy `amount`
   * in major units (FT-097). Both may be sent; then they must agree.
   */
  static moneyAmount(data: { amount?: unknown; amountMinor?: unknown }): Result<number, ValidationError> {
    const resolved = resolveAmountMinor(data);
    if (!resolved.ok) {
      return ResultHelper.failure(new ValidationError(resolved.message, 'amount'));
    }
    if (resolved.amountMinor < 1) {
      return ResultHelper.failure(new ValidationError('Amount must be at least 0.01', 'amount'));
    }
    if (resolved.amountMinor > MAX_RECORD_AMOUNT_MINOR) {
      return ResultHelper.failure(new ValidationError('Amount must be no more than 1,000,000,000', 'amount'));
    }
    return ResultHelper.success(resolved.amountMinor);
  }

  static category(value: unknown): Result<string, ValidationError> {
    const stringResult = this.string(value, 'category');
    if (!stringResult.success) return stringResult;

    return this.maxLength(stringResult.data, 50, 'category');
  }

  static description(value: unknown): Result<string, ValidationError> {
    const stringResult = this.string(value, 'description');
    if (!stringResult.success) return stringResult;

    return this.maxLength(stringResult.data, MAX_NOTE_LENGTH, 'description');
  }

  static transactionType(value: unknown): Result<'income' | 'expense', ValidationError> {
    return this.oneOf(value, ['income', 'expense'] as const, 'type');
  }

  static boolean(value: unknown, fieldName: string): Result<boolean, ValidationError> {
    if (typeof value !== 'boolean') {
      return ResultHelper.failure(new ValidationError(`${fieldName} must be a boolean`, fieldName));
    }
    return ResultHelper.success(value);
  }

  static transactionSemanticType(value: unknown): Result<TransactionSemanticType, ValidationError> {
    if (!isTransactionSemanticType(value)) {
      return ResultHelper.failure(
        new ValidationError(
          `semanticType must be one of: ${TRANSACTION_SEMANTIC_TYPES.join(', ')}`,
          'semanticType'
        )
      );
    }
    return ResultHelper.success(value);
  }
}

/**
 * Combine multiple validation results
 */
export class ValidationChain {
  private errors: ValidationError[] = [];

  validate<T>(result: Result<T, ValidationError>): this {
    if (!result.success) {
      this.errors.push(result.error);
    }
    return this;
  }

  getResult(): Result<true, ValidationError[]> {
    if (this.errors.length > 0) {
      return ResultHelper.failure(this.errors);
    }
    return ResultHelper.success(true);
  }

  hasErrors(): boolean {
    return this.errors.length > 0;
  }

  getErrors(): ValidationError[] {
    return this.errors;
  }
}