import { Result, ResultHelper } from '../../../../shared/domain/types/Result';
import { ValidationError } from '../../../../shared/domain/errors/AppError';
import { Validators } from '../../../../shared/application/validation/validators';
import { wholeSumMinor } from '../../../../shared/domain/money/money';
import { isRecordCurrency } from '../../../transaction/domain/recordSource';
import { isClientId } from '../../../transaction/domain/clientId';
import { parseCapturedAt } from '../../domain/capturedAt';
import { paymentName } from '../../domain/paymentCapture';
import { isValidDateOnly } from '../../../../shared/domain/dates/dateOnly';
import { READY_RECORD_LIMITS, ReadyRecordCaptureRequest } from '../../domain/quickCaptureTypes';

/** The fields of a ready record the body carries; who it is for comes from the auth middleware. */
export type ReadyRecordFields = Omit<ReadyRecordCaptureRequest, 'userId' | 'userName'>;

function refused<T>(message: string, field: string): Result<T, ValidationError> {
  return ResultHelper.failure(new ValidationError(message, field));
}

/** An id the phone took from its copy: a non-empty string of up to `READY_RECORD_LIMITS.id` characters. */
function isId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= READY_RECORD_LIMITS.id;
}

/**
 * Reads a ready record from the body of `POST /api/quick-capture/record` (#655), in the order the contract lists the
 * errors: amountMinor, currency, type, categoryId, note, merchant, accountId, clientId, capturedAt, date. The limits of `capturedAt`
 * are checked by the service, after a repeat is answered (FT-175).
 */
export function readReadyRecord(body: Record<string, unknown>): Result<ReadyRecordFields, ValidationError> {
  const { amountMinor: asWritten, currency } = body;
  if (typeof asWritten !== 'number' || !Number.isSafeInteger(asWritten)) {
    return refused('amountMinor must be a whole number of minor units: 2500000 for 25 000 сум', 'amountMinor');
  }
  // Сумы are whole (FT-185), as for a payment
  const amountMinor = currency === 'UZS' ? wholeSumMinor(asWritten) : asWritten;
  const inRange = Validators.moneyAmount({ amountMinor });
  if (!inRange.success) return refused(inRange.error.message, 'amountMinor');

  if (!isRecordCurrency(currency)) return refused('currency must be UZS or USD', 'currency');

  const type = body.type ?? 'expense';
  if (type !== 'expense' && type !== 'income') return refused('type must be expense or income', 'type');

  const { categoryId } = body;
  if (!isId(categoryId)) return refused(`categoryId is required: up to ${READY_RECORD_LIMITS.id} characters`, 'categoryId');

  const note = body.note === undefined || body.note === null ? '' : body.note;
  if (typeof note !== 'string' || note.length > READY_RECORD_LIMITS.note) {
    return refused(`note must be a string of up to ${READY_RECORD_LIMITS.note} characters`, 'note');
  }

  const merchant = body.merchant === undefined || body.merchant === null ? undefined : body.merchant;
  if (merchant !== undefined && (typeof merchant !== 'string' || merchant.length > READY_RECORD_LIMITS.merchant)) {
    return refused(`merchant must be a string of up to ${READY_RECORD_LIMITS.merchant} characters`, 'merchant');
  }
  const tidyMerchant = paymentName(merchant);

  const accountId = body.accountId === undefined || body.accountId === null ? undefined : body.accountId;
  if (accountId !== undefined && !isId(accountId)) {
    return refused(`accountId must be a string of up to ${READY_RECORD_LIMITS.id} characters`, 'accountId');
  }

  const { clientId } = body;
  if (!isClientId(clientId)) {
    return refused('clientId is required for a ready record: up to 64 letters, digits or «-»', 'clientId');
  }

  const capturedAt = body.capturedAt === undefined || body.capturedAt === null ? undefined : parseCapturedAt(body.capturedAt);
  if (capturedAt === null) {
    return refused('capturedAt must be an ISO 8601 time with seconds and a time zone, like 2026-10-27T09:15:00+05:00', 'capturedAt');
  }

  const date = body.date === undefined || body.date === null ? undefined : body.date;
  if (date !== undefined && !isValidDateOnly(date)) return refused('date must be a day like 2026-12-05', 'date');

  return ResultHelper.success({
    amountMinor,
    currency,
    type,
    categoryId,
    note: note.replace(/\s+/g, ' ').trim(),
    clientId,
    ...(tidyMerchant ? { merchant: tidyMerchant } : {}),
    ...(accountId ? { accountId } : {}),
    ...(capturedAt ? { capturedAt } : {}),
    ...(date ? { date } : {}),
  });
}
