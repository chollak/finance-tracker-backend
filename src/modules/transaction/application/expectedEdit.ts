import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { ValidationError } from '../../../shared/domain/errors/AppError';
import { EditField, EditValues } from '../domain/editGroups';
import { isTransactionSemanticType } from '../domain/transactionSemanticType';
import { textEdit } from '../domain/recordEdit';

type Check = (value: unknown) => string | number | boolean | undefined;

const nonEmptyText = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined);
/** A note or a merchant the phone saw: text or null, compared trimmed, none as '' (FT-248). */
const textOrNone = (value: unknown) => (value === null || typeof value === 'string' ? textEdit(value) : undefined);

/** How each field of `expected` must look; a field it does not know is refused. */
const CHECKS: Record<EditField, Check> = {
  amountMinor: value => (typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined),
  currency: value => (value === 'UZS' || value === 'USD' ? value : undefined),
  accountId: nonEmptyText,
  type: value => (value === 'income' || value === 'expense' ? value : undefined),
  semanticType: value => (isTransactionSemanticType(value) ? value : undefined),
  categoryId: nonEmptyText,
  needsReview: value => (typeof value === 'boolean' ? value : undefined),
  description: textOrNone,
  merchant: textOrNone,
  // As the phone saw it: a record of before FT-100 may keep a whole moment
  date: nonEmptyText,
};

/** `expected` of `PUT /api/transactions/:id` (#480), checked: an object of known fields, each of its kind. */
export function parseExpected(raw: unknown): Result<EditValues, ValidationError> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return ResultHelper.failure(new ValidationError('expected must be an object of the values the edit was made over', 'expected'));
  }
  const values: EditValues = {};
  for (const [field, value] of Object.entries(raw as Record<string, unknown>)) {
    // Own keys only: `__proto__`, `constructor`, `toString` are keys of every object, not fields (#491)
    if (!Object.prototype.hasOwnProperty.call(CHECKS, field)) {
      return ResultHelper.failure(new ValidationError(`expected.${field} is not a field of an edit`, 'expected'));
    }
    const checked = CHECKS[field as EditField](value);
    if (checked === undefined) return ResultHelper.failure(new ValidationError(`expected.${field} is not a valid value`, 'expected'));
    values[field as EditField] = checked;
  }
  return ResultHelper.success(values);
}
