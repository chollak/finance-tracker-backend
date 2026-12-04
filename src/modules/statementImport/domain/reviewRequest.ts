import { ValidationError } from '../../../shared/domain/errors/AppError';
import { CardAccount, StatementReviewRequest } from './statementReview';
import {
  STATEMENT_OPERATION_KINDS, StatementDirection, StatementOperation, StatementOperationKind, StatementSource, StatementStatus,
} from './statementOperation';

/**
 * The body of `POST /api/statements/review` (#625): the operations of the parsed files as `/parse` gave them, and the
 * account the user picked for each card. Checked field by field: the review trusts the shape, not the client.
 */

/** A year of two cards is a few thousand rows; more is not a statement. */
export const REVIEW_LIMITS = { operations: 5000, cards: 50, text: 500 } as const;

const OCCURRED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const CARD = /^\d{4}$/;
const CURRENCY = /^[A-Z]{3}$/;
const SOURCES: readonly StatementSource[] = ['tbc', 'payme', 'receipt'];
const DIRECTIONS: readonly StatementDirection[] = ['debit', 'credit'];
const STATUSES: readonly StatementStatus[] = ['completed', 'pending', 'other'];

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);
const text = (value: unknown, max: number = REVIEW_LIMITS.text): value is string => typeof value === 'string' && value.length <= max;

export function parseReviewRequest(body: unknown): StatementReviewRequest | ValidationError {
  if (!isObject(body)) return new ValidationError('The body must be an object with operations and cards', 'body');
  const { operations, cards } = body;
  if (!Array.isArray(operations) || operations.length === 0 || operations.length > REVIEW_LIMITS.operations) {
    return new ValidationError(`operations must be a list of 1 to ${REVIEW_LIMITS.operations} operations`, 'operations');
  }
  if (!Array.isArray(cards) || cards.length > REVIEW_LIMITS.cards) {
    return new ValidationError(`cards must be a list of at most ${REVIEW_LIMITS.cards} cards`, 'cards');
  }
  const parsedCards: CardAccount[] = [];
  for (const [index, card] of cards.entries()) {
    if (!isObject(card) || typeof card.cardLast4 !== 'string' || !CARD.test(card.cardLast4) || !text(card.accountId, 64) || !card.accountId) {
      return new ValidationError('A card is { cardLast4: four digits, accountId }', `cards[${index}]`);
    }
    if (parsedCards.some(known => known.cardLast4 === card.cardLast4)) {
      return new ValidationError('A card is given an account once', `cards[${index}].cardLast4`);
    }
    parsedCards.push({ cardLast4: card.cardLast4, accountId: card.accountId });
  }
  const parsedOperations: StatementOperation[] = [];
  for (const [index, operation] of operations.entries()) {
    const parsed = parseOperation(operation);
    if (typeof parsed === 'string') return new ValidationError(`An operation has a wrong ${parsed}`, `operations[${index}].${parsed}`);
    parsedOperations.push(parsed);
  }
  return { operations: parsedOperations, cards: parsedCards };
}

/** The operation, or the name of its first wrong field. */
function parseOperation(value: unknown): StatementOperation | string {
  if (!isObject(value)) return 'operation';
  const op = value;
  if (!oneOf(SOURCES, op.source)) return 'source';
  if (!text(op.externalId, 100) || !op.externalId) return 'externalId';
  if (op.cardLast4 !== null && (typeof op.cardLast4 !== 'string' || !CARD.test(op.cardLast4))) return 'cardLast4';
  if (typeof op.occurredAt !== 'string' || !OCCURRED_AT.test(op.occurredAt) || Number.isNaN(Date.parse(op.occurredAt))) return 'occurredAt';
  if (!Number.isSafeInteger(op.amountMinor) || (op.amountMinor as number) <= 0) return 'amountMinor';
  if (typeof op.currency !== 'string' || !CURRENCY.test(op.currency)) return 'currency';
  if (!oneOf(DIRECTIONS, op.direction)) return 'direction';
  if (!oneOf<StatementOperationKind>(STATEMENT_OPERATION_KINDS, op.kind)) return 'kind';
  if (!text(op.merchant)) return 'merchant';
  if (!oneOf(STATUSES, op.status)) return 'status';
  if (op.statusLabel !== undefined && !text(op.statusLabel, 100)) return 'statusLabel';
  const hasOriginal = op.originalAmount !== undefined || op.originalCurrency !== undefined;
  if (hasOriginal && !(typeof op.originalAmount === 'number' && Number.isFinite(op.originalAmount) && op.originalAmount > 0)) return 'originalAmount';
  if (hasOriginal && (typeof op.originalCurrency !== 'string' || !CURRENCY.test(op.originalCurrency))) return 'originalCurrency';
  return {
    source: op.source,
    externalId: op.externalId,
    cardLast4: op.cardLast4,
    occurredAt: op.occurredAt,
    amountMinor: op.amountMinor as number,
    currency: op.currency,
    ...(hasOriginal ? { originalAmount: op.originalAmount as number, originalCurrency: op.originalCurrency as string } : {}),
    direction: op.direction,
    kind: op.kind,
    merchant: op.merchant,
    // Derived from the status, as the parser sets it: the two never disagree
    pending: op.status === 'pending',
    status: op.status,
    statusLabel: typeof op.statusLabel === 'string' ? op.statusLabel : '',
  };
}
