import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { ValidationError } from '../../../shared/domain/errors/AppError';
import { MAX_ABS_AMOUNT_MINOR, isMinorInteger } from '../../../shared/domain/money/money';
import { isValidDateOnly } from '../../../shared/domain/dates/dateOnly';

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
  /** The day on the user's calendar, `YYYY-MM-DD`: the first ten characters of the operation's `occurredAt`. */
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
  date: string;
  note: string | null;
}

export interface CommitRequest {
  records: CommitRecordItem[];
  moves: CommitMoveItem[];
}

/** Records and moves of one commit together: a fortnight of two cards is about a hundred. */
export const COMMIT_MAX_ITEMS = 500;
/** As a move's note (`MOVE_NOTE_MAX_LENGTH`); a merchant of a statement is a line of the bank's. */
export const COMMIT_TEXT_MAX_LENGTH = 200;

/** `tbc:<bank id>[:n]` or `payme:<20 hex>:<n>` as the parser makes them (#624, `withExternalIds`). */
const EXTERNAL_ID = /^(?:tbc|payme):[A-Za-z0-9]{1,40}(?::\d{1,4})?$/;

export function isStatementExternalId(value: unknown): value is string {
  return typeof value === 'string' && EXTERNAL_ID.test(value);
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

function dateOf(value: unknown, field: string): Result<string, ValidationError> {
  return isValidDateOnly(value) ? ResultHelper.success(value) : fail(`${field} must be a date YYYY-MM-DD`, field);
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
  const date = dateOf(value.date, `${at}.date`);
  if (!date.success) return date;
  const merchant = textOf(value.merchant, `${at}.merchant`);
  if (!merchant.success) return merchant;
  const note = textOf(value.note, `${at}.note`);
  if (!note.success) return note;
  return ResultHelper.success({
    externalId: externalId.data, type: value.type, amountMinor: amountMinor.data, accountId: accountId.data,
    categoryId: categoryId.data, date: date.data, merchant: merchant.data, note: note.data,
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
  const date = dateOf(value.date, `${at}.date`);
  if (!date.success) return date;
  const note = textOf(value.note, `${at}.note`);
  if (!note.success) return note;
  return ResultHelper.success({
    externalIds, fromAccountId: fromAccountId.data, toAccountId: toAccountId.data, amountMinor: amountMinor.data,
    date: date.data, note: note.data,
  });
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

  const count = records.data.length + moves.data.length;
  if (count === 0) return fail('Nothing to write: records and moves are empty', 'records');
  if (count > COMMIT_MAX_ITEMS) return fail(`At most ${COMMIT_MAX_ITEMS} records and moves at once`, 'records');

  const seen = new Set<string>();
  const named = [...records.data.map(record => record.externalId), ...moves.data.flatMap(move => move.externalIds)];
  for (const externalId of named) {
    if (seen.has(externalId)) return fail(`The operation ${externalId} is named twice`, 'externalId');
    seen.add(externalId);
  }
  return ResultHelper.success({ records: records.data, moves: moves.data });
}
