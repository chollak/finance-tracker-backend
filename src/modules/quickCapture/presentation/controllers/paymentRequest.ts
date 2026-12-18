import { Result, ResultHelper } from '../../../../shared/domain/types/Result';
import { ValidationError } from '../../../../shared/domain/errors/AppError';
import { Validators } from '../../../../shared/application/validation/validators';
import { wholeSumMinor } from '../../../../shared/domain/money/money';
import { isRecordCurrency } from '../../../transaction/domain/recordSource';
import { isClientId } from '../../../transaction/domain/clientId';
import { parseCapturedAt } from '../../domain/capturedAt';
import { isPaymentPendingReason, PAYMENT_NAME_LIMITS, paymentAmountMinor, paymentName } from '../../domain/paymentCapture';
import { PaymentCaptureRequest } from '../../domain/quickCaptureTypes';

/** The fields of a payment the body carries; who it is for comes from the auth middleware. */
export type PaymentFields = Omit<PaymentCaptureRequest, 'userId' | 'userName'>;

const AMOUNT_FORMAT = 'amount must be a decimal string of сум or dollars with a dot, like "25000" or "4.50"';

function refused<T>(message: string, field: string): Result<T, ValidationError> {
  return ResultHelper.failure(new ValidationError(message, field));
}

/** An optional name: absent, null or blank is none; anything else must be a string within the limit. */
function optionalName(value: unknown, field: string, limit: number): Result<string | undefined, ValidationError> {
  if (value === undefined || value === null) return ResultHelper.success(undefined);
  const name = typeof value === 'string' ? paymentName(value) : null;
  if (name === null || (name !== undefined && name.length > limit)) {
    return refused(`${field} must be a string of up to ${limit} characters`, field);
  }
  return ResultHelper.success(name);
}

/**
 * Reads a payment from the body of `POST /api/quick-capture/payment` (FT-176), in the order the contract lists the
 * errors: amount, currency, merchant, accountName, clientId, capturedAt, needsReview. The limits of `capturedAt` are checked by the
 * service, after a repeat is answered (FT-175).
 */
export function readPayment(body: Record<string, unknown>): Result<PaymentFields, ValidationError> {
  if (body.pendingReason !== undefined && body.pendingReason !== null) return readPendingPayment(body);
  const asWritten = paymentAmountMinor(body.amount);
  if (asWritten === null) return refused(AMOUNT_FORMAT, 'amount');
  // Сумы are whole (FT-185): «1234.50» UZS is 1 235 сум, and «0.49» is no сум at all, refused by the range below
  const amountMinor = body.currency === 'UZS' ? wholeSumMinor(asWritten) : asWritten;
  const inRange = Validators.moneyAmount({ amountMinor });
  if (!inRange.success) return refused(inRange.error.message, 'amount');

  const { currency } = body;
  if (!isRecordCurrency(currency)) return refused('currency must be UZS or USD', 'currency');

  const common = readCommon(body);
  if (!common.success) return common;

  const { needsReview } = body;
  if (needsReview !== undefined && needsReview !== null && typeof needsReview !== 'boolean') {
    return refused('needsReview must be true or false', 'needsReview');
  }

  return ResultHelper.success({
    amountMinor,
    currency,
    ...common.data,
    ...(needsReview === true ? { needsReview: true } : {}),
  });
}

/**
 * A payment with no amount to write (#986): `pendingReason`, and no amount but 0. Written in сум with 0; the amount
 * Wallet gave in another currency comes as `walletAmount`, text for the note.
 */
function readPendingPayment(body: Record<string, unknown>): Result<PaymentFields, ValidationError> {
  const { pendingReason } = body;
  if (!isPaymentPendingReason(pendingReason)) {
    return refused('pendingReason must be no_amount or foreign_currency', 'pendingReason');
  }
  if (body.amount !== undefined && body.amount !== null && paymentAmountMinor(body.amount) !== 0) {
    return refused('a payment with pendingReason has no amount, or "0"', 'amount');
  }
  const walletAmount = optionalName(body.walletAmount, 'walletAmount', PAYMENT_NAME_LIMITS.walletAmount);
  if (!walletAmount.success) return walletAmount;
  const common = readCommon(body);
  if (!common.success) return common;
  return ResultHelper.success({
    amountMinor: 0,
    currency: 'UZS',
    ...common.data,
    pendingReason,
    needsReview: true,
    ...(walletAmount.data ? { walletAmount: walletAmount.data } : {}),
  });
}

type CommonFields = Pick<PaymentFields, 'merchant' | 'accountName' | 'clientId' | 'capturedAt'>;

/** Merchant, account, client id and moment: the same for every payment. */
function readCommon(body: Record<string, unknown>): Result<CommonFields, ValidationError> {
  const merchant = optionalName(body.merchant, 'merchant', PAYMENT_NAME_LIMITS.merchant);
  if (!merchant.success) return merchant;
  const accountName = optionalName(body.accountName, 'accountName', PAYMENT_NAME_LIMITS.accountName);
  if (!accountName.success) return accountName;

  const { clientId } = body;
  if (!isClientId(clientId)) {
    return refused('clientId is required for a payment: up to 64 letters, digits or «-»', 'clientId');
  }

  const capturedAt = body.capturedAt === undefined || body.capturedAt === null ? undefined : parseCapturedAt(body.capturedAt);
  if (capturedAt === null) {
    return refused('capturedAt must be an ISO 8601 time with seconds and a time zone, like 2026-10-27T09:15:00+05:00', 'capturedAt');
  }

  return ResultHelper.success({
    clientId,
    ...(merchant.data ? { merchant: merchant.data } : {}),
    ...(accountName.data ? { accountName: accountName.data } : {}),
    ...(capturedAt ? { capturedAt } : {}),
  });
}
