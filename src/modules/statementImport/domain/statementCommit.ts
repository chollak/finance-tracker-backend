import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { ValidationError } from '../../../shared/domain/errors/AppError';
import { MAX_ABS_AMOUNT_MINOR, isMinorInteger } from '../../../shared/domain/money/money';
import { isValidDateOnly, toDateOnly } from '../../../shared/domain/dates/dateOnly';

/**
 * What the user accepted of a statement, for `POST /api/statements/commit` (#626): new records and moves between own
 * accounts, each with the operations of the statement it stands for. The amounts are in сум — a statement's
 * `amountMinor` (#624) — so every account named must be in сум.
 */
export interface CommitRecordItem {
  externalId: string;
  type: 'expense' | 'income';
  amountMinor: number;
  accountId: string;
  categoryId: string;
  /** When the bank made it, as the parse gives it: `2026-11-08T08:02:00+05:00`. */
  occurredAt: string;
  /** Its day on the user's calendar, `YYYY-MM-DD`, made of `occurredAt`. */
  date: string;
  merchant: string | null;
  note: string | null;
}

export interface CommitMoveItem {
  /** One operation (a cash withdrawal, a deposit) or two (a debit of one own card and the credit of another). */
  externalIds: string[];
  fromAccountId: string;
  toAccountId: string;
  amountMinor: number;
  /** When the bank made it (the debit's, for a pair). */
  occurredAt: string;
  date: string;
  note: string | null;
}

/**
 * An operation the review found already written (#919) — «Уже есть», a record or a move of the user — and the user
 * accepted: the ledger keeps the pair, so that record closes no other operation of a later statement (a purchase of the
 * same amount a day later used to find it by posting, #645) and the operation is «уже есть» by its id next time.
 */
export interface CommitMatchItem {
  externalId: string;
  kind: 'record' | 'move';
  targetId: string;
}

export interface CommitRequest {
  records: CommitRecordItem[];
  moves: CommitMoveItem[];
  /** Optional for older clients. */
  matched: CommitMatchItem[];
}

/**
 * Records and moves of one commit together: a fortnight of two cards is about a hundred, a year of three a few
 * thousand operations. An item is ~350 bytes as the client sends it, under 900 with a merchant and a note of 200
 * characters each — 2000 of the largest fit the commit's 2 MB body (`STATEMENT_COMMIT_BODY_LIMIT_BYTES`).
 */
export const COMMIT_MAX_ITEMS = 2000;
/** As a move's note (`MOVE_NOTE_MAX_LENGTH`); a merchant of a statement is a line of the bank's. */
export const COMMIT_TEXT_MAX_LENGTH = 200;

/** `tbc:<bank id>[:n]` or `payme:<20 hex>:<n>` as the parser makes them (#624, `withExternalIds`). */
const EXTERNAL_ID = /^(?:tbc|payme):[A-Za-z0-9]{1,40}(?::\d{1,4})?$/;
/** `receipt:<bank>:<id>[:to|:fee]` as `operationsOfReceipt` makes them (#629). */
const RECEIPT_EXTERNAL_ID = /^receipt:(?:payme|uzum|alif|tbc):[A-Za-z0-9]{1,32}(?::(?:to|fee))?$/;

export function isStatementExternalId(value: unknown): value is string {
  return typeof value === 'string' && (EXTERNAL_ID.test(value) || RECEIPT_EXTERNAL_ID.test(value));
}

/** An operation of a bank's receipt shared to the app (#629), not of a statement file. */
export function isReceiptExternalId(externalId: string): boolean {
  return externalId.startsWith('receipt:');
}

/**
 * The `clientId` of a record written from the operation (FT-106): `stmt-tbc-4000000001`, `stmt-payme-<hex>-1`. «:» is
 * not allowed in a client id, «-» is not in an external id, so two operations never share one.
 */
export function statementClientId(externalId: string): string {
  return `stmt-${externalId.replace(/:/g, '-')}`;
}

type Body = Record<string, unknown>;
const fail = (message: string, field: string) => ResultHelper.failure(new ValidationError(message, field));
const isObject = (value: unknown): value is Body => typeof value === 'object' && value !== null && !Array.isArray(value);

function idOf(value: unknown, field: string): Result<string, ValidationError> {
  return typeof value === 'string' && value.trim() !== '' && value.length <= 64
    ? ResultHelper.success(value)
    : fail(`${field} must be an id`, field);
}

function amountOf(value: unknown, field: string): Result<number, ValidationError> {
  return isMinorInteger(value) && value >= 1 && value <= MAX_ABS_AMOUNT_MINOR
    ? ResultHelper.success(value)
    : fail(`${field} must be a positive integer number of minor units`, field);
}

/** An ISO moment with its offset or `Z`, as `StatementOperation.occurredAt` is; seconds and fractions optional. */
const OCCURRED_AT = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** The moment and its day in Tashkent (`toDateOnly`): 20:30 UTC is the next day there. */
function occurredAtOf(value: unknown, field: string): Result<{ occurredAt: string; date: string }, ValidationError> {
  const match = typeof value === 'string' ? OCCURRED_AT.exec(value) : null;
  if (!match || !isValidDateOnly(match[1]) || Number.isNaN(Date.parse(value as string))) {
    return fail(`${field} must be a moment with its offset, 2026-11-08T08:02:00+05:00`, field);
  }
  return ResultHelper.success({ occurredAt: value as string, date: toDateOnly(value as string) });
}

/** An optional line of text: trimmed, empty is none. */
function textOf(value: unknown, field: string): Result<string | null, ValidationError> {
  if (value === undefined || value === null) return ResultHelper.success(null);
  if (typeof value !== 'string') return fail(`${field} must be a string`, field);
  const text = value.trim();
  if (text.length > COMMIT_TEXT_MAX_LENGTH) return fail(`${field} must be at most ${COMMIT_TEXT_MAX_LENGTH} characters`, field);
  return ResultHelper.success(text || null);
}

function externalIdOf(value: unknown, field: string): Result<string, ValidationError> {
  return isStatementExternalId(value) ? ResultHelper.success(value) : fail(`${field} must be an operation id of a statement`, field);
}

function recordOf(value: unknown, at: string): Result<CommitRecordItem, ValidationError> {
  if (!isObject(value)) return fail(`${at} must be an object`, at);
  const externalId = externalIdOf(value.externalId, `${at}.externalId`);
  if (!externalId.success) return externalId;
  if (value.type !== 'expense' && value.type !== 'income') return fail(`${at}.type must be "expense" or "income"`, `${at}.type`);
  const amountMinor = amountOf(value.amountMinor, `${at}.amountMinor`);
  if (!amountMinor.success) return amountMinor;
  const accountId = idOf(value.accountId, `${at}.accountId`);
  if (!accountId.success) return accountId;
  const categoryId = idOf(value.categoryId, `${at}.categoryId`);
  if (!categoryId.success) return categoryId;
  const moment = occurredAtOf(value.occurredAt, `${at}.occurredAt`);
  if (!moment.success) return moment;
  const merchant = textOf(value.merchant, `${at}.merchant`);
  if (!merchant.success) return merchant;
  const note = textOf(value.note, `${at}.note`);
  if (!note.success) return note;
  return ResultHelper.success({
    externalId: externalId.data, type: value.type, amountMinor: amountMinor.data, accountId: accountId.data,
    categoryId: categoryId.data, ...moment.data, merchant: merchant.data, note: note.data,
  });
}

function moveOf(value: unknown, at: string): Result<CommitMoveItem, ValidationError> {
  if (!isObject(value)) return fail(`${at} must be an object`, at);
  const ids = value.externalIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 2) {
    return fail(`${at}.externalIds must name one or two operations`, `${at}.externalIds`);
  }
  const externalIds: string[] = [];
  for (const [index, id] of ids.entries()) {
    const externalId = externalIdOf(id, `${at}.externalIds[${index}]`);
    if (!externalId.success) return externalId;
    externalIds.push(externalId.data);
  }
  const fromAccountId = idOf(value.fromAccountId, `${at}.fromAccountId`);
  if (!fromAccountId.success) return fromAccountId;
  const toAccountId = idOf(value.toAccountId, `${at}.toAccountId`);
  if (!toAccountId.success) return toAccountId;
  if (fromAccountId.data === toAccountId.data) return fail(`${at}: fromAccountId and toAccountId must differ`, `${at}.toAccountId`);
  const amountMinor = amountOf(value.amountMinor, `${at}.amountMinor`);
  if (!amountMinor.success) return amountMinor;
  const moment = occurredAtOf(value.occurredAt, `${at}.occurredAt`);
  if (!moment.success) return moment;
  const note = textOf(value.note, `${at}.note`);
  if (!note.success) return note;
  return ResultHelper.success({
    externalIds, fromAccountId: fromAccountId.data, toAccountId: toAccountId.data, amountMinor: amountMinor.data,
    ...moment.data, note: note.data,
  });
}

function matchOf(value: unknown, at: string): Result<CommitMatchItem, ValidationError> {
  if (!isObject(value)) return fail(`${at} must be an object`, at);
  const externalId = externalIdOf(value.externalId, `${at}.externalId`);
  if (!externalId.success) return externalId;
  if (value.kind !== 'record' && value.kind !== 'move') return fail(`${at}.kind must be "record" or "move"`, `${at}.kind`);
  const targetId = idOf(value.targetId, `${at}.targetId`);
  if (!targetId.success) return targetId;
  return ResultHelper.success({ externalId: externalId.data, kind: value.kind, targetId: targetId.data });
}

function itemsOf<T>(value: unknown, field: string, read: (item: unknown, at: string) => Result<T, ValidationError>): Result<T[], ValidationError> {
  if (value === undefined) return ResultHelper.success([]);
  if (!Array.isArray(value)) return fail(`${field} must be an array`, field);
  const items: T[] = [];
  for (const [index, item] of value.entries()) {
    const parsed = read(item, `${field}[${index}]`);
    if (!parsed.success) return parsed;
    items.push(parsed.data);
  }
  return ResultHelper.success(items);
}

/**
 * The body of a commit, checked whole before anything is looked up: at least one item, at most `COMMIT_MAX_ITEMS`, and
 * no operation named twice — in two records, a record and a move, or twice in one move.
 */
export function parseCommitRequest(body: unknown): Result<CommitRequest, ValidationError> {
  if (!isObject(body)) return fail('The body must be an object with records and moves', 'body');
  const records = itemsOf(body.records, 'records', recordOf);
  if (!records.success) return records;
  const moves = itemsOf(body.moves, 'moves', moveOf);
  if (!moves.success) return moves;
  const matched = itemsOf(body.matched, 'matched', matchOf);
  if (!matched.success) return matched;

  const count = records.data.length + moves.data.length + matched.data.length;
  if (count === 0) return fail('Nothing to write: records, moves and matched are empty', 'records');
  if (count > COMMIT_MAX_ITEMS) return fail(`At most ${COMMIT_MAX_ITEMS} records, moves and matched at once`, 'records');

  const seen = new Set<string>();
  const named = [
    ...records.data.map(record => record.externalId), ...moves.data.flatMap(move => move.externalIds),
    ...matched.data.map(match => match.externalId),
  ];
  for (const externalId of named) {
    if (seen.has(externalId)) return fail(`The operation ${externalId} is named twice`, 'externalId');
    seen.add(externalId);
  }
  return ResultHelper.success({ records: records.data, moves: moves.data, matched: matched.data });
}
