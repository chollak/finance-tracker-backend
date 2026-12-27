import { Account } from '../../account/domain/account';
import { AccountMove } from '../../account/domain/accountMove';
import { Category } from '../../category/domain/category';
import { APPLE_PAY_SOURCE, RECEIPT_SOURCE, RecordSource, STATEMENT_SOURCE } from '../../transaction/domain/recordSource';
import { Transaction } from '../../transaction/domain/transactionEntity';
import { merchantKey } from '../../voiceProcessing/domain/lessonWords';
import { addDaysToDateOnly } from '../../../shared/domain/dates/dateOnly';
import { addToHistory, guessCategory, MerchantHistory, RecordType } from './categoryGuessing';
import { amountGapOf, assignClosest, Closeness, closenessOf, Edge, isPostedAtNight, MATCH_WINDOW, OperationMoment, postedLaterOf } from './operationMatching';
import { ImportedTarget, statementSourceOf } from './statementLedger';
import { StatementOperation, StatementOperationKind } from './statementOperation';
import {
  AlreadyItem, AskItem, AskReason, CategoryGuess, GroupSummary, MatchedBy, NewItem, SkipItem, SkipReason, StatementReview,
  StatementReviewRequest, TransferItem, TransferReason,
} from './statementReview';

/** The user's data the review reads (`StatementReviewSources`), and what earlier commits wrote (#626, the ledger). */
export interface ReviewData {
  accounts: readonly Account[];
  records: readonly Transaction[];
  moves: readonly AccountMove[];
  categories: readonly Category[];
  learnedMerchants: ReadonlyMap<string, string>;
  /** The user's rules «магазин → категория» (roadmap №4), `merchantKey` → category id; empty without any. */
  merchantRules?: ReadonlyMap<string, string>;
  links: ReadonlyMap<string, ImportedTarget>;
  /** Record id → the external ids of the operations the ledger links to it (`linkedRecordOperations`); none — empty. */
  linkedOperations?: ReadonlyMap<string, ReadonlySet<string>>;
}

/** Rows that may be a move between accounts: found among moves before records. */
const MOVE_LIKE: ReadonlySet<StatementOperationKind> = new Set(['own_transfer', 'deposit_transfer', 'cash_withdrawal', 'card_transfer', 'other']);
/** Rows that may be one half of a transfer between two cards of the statement. */
const PAIRABLE: ReadonlySet<StatementOperationKind> = new Set(['own_transfer', 'card_transfer', 'other']);
/** An account named so is where deposit transfers go. */
const DEPOSIT_NAME = /вклад|депозит|deposit/i;

type Decision =
  | { group: 'already'; accountId: string | null; match: AlreadyItem['match'] }
  | { group: 'skip'; reason: SkipReason }
  | { group: 'transfer'; transfer: TransferItem }
  | { group: 'new'; accountId: string; type: RecordType; category: CategoryGuess }
  | { group: 'ask'; accountId: string | null; reason: AskReason; category: CategoryGuess | null };

interface Row {
  index: number;
  operation: StatementOperation;
  moment: OperationMoment;
  account: Account | null;
}

/**
 * Puts every operation of the statement into one group (#625, statement-import.md «Сопоставление»): left out first,
 * then what an earlier commit wrote, then moves and records already in Kapelka, then pairs of own cards, then what is
 * left — new with a guessed category, a move to a known account, or a question. Groups keep the order of the input.
 */
export function reviewStatement(request: StatementReviewRequest, data: ReviewData): StatementReview {
  const decisions = new Map<number, Decision>();
  const accountsById = new Map(data.accounts.map(account => [account.id, account]));
  const accountOfCard = new Map(request.cards.map(card => [card.cardLast4, accountsById.get(card.accountId) ?? null]));
  const rows: Row[] = request.operations.map((operation, index) => ({
    index,
    operation,
    moment: { day: operation.occurredAt.slice(0, 10), ms: Date.parse(operation.occurredAt) },
    account: operation.cardLast4 ? accountOfCard.get(operation.cardLast4) ?? null : null,
  }));

  const used = leaveOut(rows, decisions, data);
  for (const row of open(rows, decisions)) {
    if (!row.account) decisions.set(row.index, { group: 'ask', accountId: null, reason: 'no_account', category: null });
    else if (row.account.currency !== row.operation.currency) {
      decisions.set(row.index, { group: 'ask', accountId: row.account.id, reason: 'currency', category: null });
    }
  }
  const foreign = open(rows, decisions).filter(row => inForeignMoney(row.operation));
  for (const row of foreign) decisions.set(row.index, { group: 'skip', reason: 'foreign_amount' });
  matchMoves(open(rows, decisions), decisions, data.moves, used);
  const linked = data.linkedOperations ?? new Map<string, ReadonlySet<string>>();
  const history = matchRecords(open(rows, decisions), decisions, data.records, used, linked);
  matchReplacedRows(rows, decisions, data, used, linked);
  matchForeignByMerchant(foreign, decisions, data.records, used, linked);
  pairTransfers(open(rows, decisions), decisions);
  const context = {
    categories: data.categories, learnedMerchants: data.learnedMerchants, merchantRules: data.merchantRules ?? new Map(), history,
  };
  const undecided = open(rows, decisions);
  for (const row of undecided) decisions.set(row.index, decide(row, data.accounts, context));
  askAboutPostings(rows, undecided, decisions, data, used, linked);

  return collect(rows, decisions);
}

const open = (rows: readonly Row[], decisions: Map<number, Decision>) => rows.filter(row => !decisions.has(row.index));

/** Below this many сум with тийины, a Payme purchase is in the money of the purchase, not in сум (#972). */
const FOREIGN_AMOUNT_BELOW_MINOR = 1000_00;

/**
 * A purchase abroad by Visa: Payme gives its amount in the money of the purchase (155,76 for $155.76) and names no
 * money at all, so the row would be written as 155,76 сум. No purchase in сум is that small with тийины; the row is left
 * out — the bank's own statement (TBC) has it in сум, or the user writes it by hand.
 */
function inForeignMoney(operation: StatementOperation): boolean {
  return operation.source === 'payme' && operation.kind === 'purchase' && operation.currency === 'UZS'
    && operation.amountMinor < FOREIGN_AMOUNT_BELOW_MINOR && operation.amountMinor % 100 !== 0;
}

/** The rows of a step by the index of their operation. */
function indexOf(rows: readonly Row[]): (index: number) => Row {
  const byIndex = new Map(rows.map(row => [row.index, row]));
  return index => {
    const row = byIndex.get(index);
    if (!row) throw new Error(`No operation ${index} in this step of the review`);
    return row;
  };
}

/**
 * The rows decided before any matching, in this order:
 * 1. an operation sent twice — `duplicate`;
 * 2. an operation an earlier commit wrote (#626, the ledger) — `already` by `external_id`, whatever its state or source;
 *    and a bank row whose Payme copy (below) the ledger holds — `already` through the copy's link: the purchase is
 *    written once, whichever file brought it first;
 * 3. a Payme copy of a bank row — `bank_statement_copy`; not posted or declined — `pending`, `not_completed`;
 * 4. a Payme row with no bank row of its own near the bank statement's days — `maybe_bank_copy`.
 *
 * Payme repeats the rows of a card whose bank (TBC) statement is loaded too, dated by their posting rather than the
 * purchase. A Payme row is a copy only when a bank row of its own is found: the same card, direction and amount, dated
 * the Payme day or up to `MATCH_WINDOW.postingDays` days before; one bank row closes one Payme row, the closest first.
 * A Payme row with no such bank row, dated within the bank statement's days or `postingDays` around them, may be a
 * posting of a purchase the bank statement does not hold (bought before it began) or a purchase of its own — the user
 * is asked. Further away it is the card's own row, matched as any other.
 *
 * Returns the records and moves the ledger holds: they close no other row (a move — no other row of its side).
 */
function leaveOut(rows: readonly Row[], decisions: Map<number, Decision>, data: ReviewData): Used {
  const seen = new Set<string>();
  const live: Row[] = [];
  for (const row of rows) {
    if (seen.has(row.operation.externalId)) decisions.set(row.index, { group: 'skip', reason: 'duplicate' });
    else live.push(row);
    seen.add(row.operation.externalId);
  }

  const used: Used = { records: new Set(), moves: new Set() };
  const directionOf = new Map(live.map(row => [row.operation.externalId, row.operation.direction]));
  for (const [externalId, link] of data.links) {
    if (link.kind === 'record') used.records.add(link.targetId);
    else for (const side of sidesOf(directionOf.get(externalId))) used.moves.add(`${link.targetId}:${side}`);
  }
  // A record deleted since is still written by the ledger: already, with no source to name
  const sources = new Map(data.records.map(record => [record.id, record.source ?? null]));
  const alreadyBy = (row: Row, link: ImportedTarget) => decisions.set(row.index, {
    group: 'already', accountId: row.account?.id ?? null,
    match: { kind: link.kind, id: link.targetId, source: link.kind === 'record' ? sources.get(link.targetId) ?? null : null, by: 'external_id' },
  });
  const copies = paymeCopies(live);
  const rowOf = indexOf(live);
  for (const row of live) {
    const link = data.links.get(row.operation.externalId);
    if (link) alreadyBy(row, link);
  }
  for (const [payme, bank] of copies) {
    const link = data.links.get(rowOf(payme).operation.externalId);
    if (link && !decisions.has(bank)) alreadyBy(rowOf(bank), link);
  }

  const periods = bankPeriods(live);
  for (const { index, operation, moment, account } of open(live, decisions)) {
    const period = operation.source === 'payme' && operation.cardLast4 !== null ? periods.get(operation.cardLast4) : undefined;
    const reason: SkipReason | null = copies.has(index) ? 'bank_statement_copy'
      : operation.status === 'pending' ? 'pending'
      : operation.status === 'other' ? 'not_completed'
      : null;
    if (reason) decisions.set(index, { group: 'skip', reason });
    else if (period && moment.day >= addDaysToDateOnly(period.from, -MATCH_WINDOW.postingDays)
      && moment.day <= addDaysToDateOnly(period.to, MATCH_WINDOW.postingDays)) {
      decisions.set(index, { group: 'ask', accountId: account?.id ?? null, reason: 'maybe_bank_copy', category: null });
    }
  }
  return used;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

/** The Payme rows a bank row of their own was found for (see `leaveOut`): Payme row's index → the bank row's. */
function paymeCopies(rows: readonly Row[]): Map<number, number> {
  const bank = rows.filter(row => row.operation.source === 'tbc' && row.operation.cardLast4 !== null);
  const edges: Edge[] = [];
  for (const payme of rows) {
    if (payme.operation.source !== 'payme' || payme.operation.cardLast4 === null) continue;
    for (const row of bank) {
      const daysBefore = dayNumber(payme.moment.day) - dayNumber(row.moment.day);
      if (row.operation.cardLast4 !== payme.operation.cardLast4 || row.operation.direction !== payme.operation.direction) continue;
      const amountGapMinor = amountGapOf(row.operation.amountMinor, payme.operation.amountMinor);
      if (amountGapMinor === null || row.operation.currency !== payme.operation.currency) continue;
      if (daysBefore < 0 || daysBefore > MATCH_WINDOW.postingDays) continue;
      edges.push({
        operation: payme.index, candidate: String(row.index), amountGapMinor,
        closeness: { by: 'time', gapMs: Math.abs(payme.moment.ms - row.moment.ms) },
      });
    }
  }
  return new Map([...assignClosest(edges)].map(([payme, edge]) => [payme, Number(edge.candidate)]));
}

/** The first and the last day of the bank's (TBC) rows of each card. */
function bankPeriods(rows: readonly Row[]): Map<string, { from: string; to: string }> {
  const periods = new Map<string, { from: string; to: string }>();
  for (const { operation, moment } of rows) {
    if (operation.source !== 'tbc' || operation.cardLast4 === null) continue;
    const known = periods.get(operation.cardLast4);
    periods.set(operation.cardLast4, known
      ? { from: moment.day < known.from ? moment.day : known.from, to: moment.day > known.to ? moment.day : known.to }
      : { from: moment.day, to: moment.day });
  }
  return periods;
}

/**
 * What records and moves are taken: by an earlier commit or by an operation of this statement. A move is taken by its
 * side — `<id>:from`, `<id>:to`: a move written for one row of a pair of own cards (the user answered «Перемещение» on
 * it, #972) still closes the other card's row of that pair.
 */
interface Used {
  records: Set<string>;
  moves: Set<string>;
}

type MoveSide = 'from' | 'to';

/** The side of a move a row of that direction is; both when the row is not known. */
const sidesOf = (direction: StatementOperation['direction'] | undefined): MoveSide[] =>
  direction === 'debit' ? ['from'] : direction === 'credit' ? ['to'] : ['from', 'to'];

const by = (closeness: { by: MatchedBy }) => closeness.by;

/** Transfers, withdrawals and deposit moves the user already wrote as a move: each side of a move closes one row. */
function matchMoves(rows: readonly Row[], decisions: Map<number, Decision>, moves: readonly AccountMove[], used: Used): void {
  const live = moves.filter(move => move.kind !== 'adjustment' && !move.deletedAt);
  const edges: Edge[] = [];
  for (const row of rows) {
    if (!MOVE_LIKE.has(row.operation.kind)) continue;
    for (const move of live) {
      const debit = row.operation.direction === 'debit';
      if (used.moves.has(`${move.id}:${debit ? 'from' : 'to'}`)) continue;
      const accountId = debit ? move.fromAccountId : move.toAccountId;
      const amount = debit ? move.fromAmountMinor : move.toAmountMinor;
      if (accountId !== row.account?.id || amount === null) continue;
      const amountGapMinor = amountGapOf(amount, row.operation.amountMinor);
      if (amountGapMinor === null) continue;
      const closeness = closenessOf(row.moment, { date: move.date, createdAt: new Date(move.createdAt).toISOString() });
      if (closeness) edges.push({ operation: row.index, candidate: `${move.id}:${debit ? 'from' : 'to'}`, closeness, amountGapMinor });
    }
  }
  const rowOf = indexOf(rows);
  for (const [index, edge] of assignClosest(edges)) {
    const row = rowOf(index);
    const id = edge.candidate.slice(0, edge.candidate.lastIndexOf(':'));
    decisions.set(index, { group: 'already', accountId: row.account?.id ?? null, match: { kind: 'move', id, source: null, by: by(edge.closeness) } });
  }
}

type LinkedOperations = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * A record an earlier load linked to another operation of the same kind of file: a Payme row is never the record of
 * another Payme row, a TBC row — of another TBC row (17.12.2026: Payme's gas payment of the 17th found the one of the
 * 15th by the posting rule, «уже есть», and was never written). A record a TBC row wrote is still found by its Payme
 * copy: that is the same purchase in another file. The posting that replaced the other row is `matchReplacedRows`'s.
 */
function linkedFromSameFile(linked: LinkedOperations, record: Transaction, row: Row): boolean {
  return linksOfSource(linked, record, row).length > 0;
}

/** The operations of the row's kind of file (`payme`, `tbc`…) the ledger links to the record. */
function linksOfSource(linked: LinkedOperations, record: Transaction, row: Row): string[] {
  const source = statementSourceOf(row.operation.externalId);
  return [...(linked.get(record.id ?? '') ?? [])].filter(externalId => statementSourceOf(externalId) === source);
}

/**
 * How close a record of another row is to a row that may be its posting; null when it cannot be. Only a row of the night
 * (`isPostedAtNight`) is a posting: two purchases of the same amount paid by day are two (#986). A record written at the
 * moment of its payment, hours after the row, is a later one.
 */
function postingClosenessOf(row: Row, record: Transaction): Closeness | null {
  if (row.operation.source === 'receipt' || !isPostedAtNight(row.operation.occurredAt)) return null;
  const written = record.createdAt ? Date.parse(record.createdAt) : NaN;
  const atPayment = record.source === APPLE_PAY_SOURCE || FROM_THE_BANK.has(record.source ?? '');
  if (atPayment && written - row.moment.ms > MATCH_WINDOW.afterMs) return null;
  const moment = { date: record.date, createdAt: record.createdAt ?? null };
  return closenessOf(row.moment, moment) ?? postedLaterOf(row.moment, moment, MATCH_WINDOW.replacedRowDays);
}

/**
 * Pairs rows with the records of rows this statement does not hold, closest first. A row the ledger holds, whose record
 * the user deleted, takes its record too: it was the second copy of that purchase (#990), and the record left must not
 * close the next purchase of the same amount.
 */
function assignPostings(
  rows: readonly Row[], open: ReadonlySet<number>, data: ReviewData, used: Used, linked: LinkedOperations,
  fits: (record: Transaction, row: Row) => boolean,
): Map<number, Edge> {
  const live = new Set(data.records.map(record => record.id));
  const candidates = new Map<string, Transaction[]>();
  for (const record of data.records) {
    if (!record.id || used.records.has(record.id) || !linked.has(record.id)) continue;
    const key = recordKey(record.accountId, record.type, record.currency ?? 'UZS', record.amountMinor);
    candidates.set(key, [...(candidates.get(key) ?? []), record]);
  }
  const edges: Edge[] = [];
  for (const row of rows) {
    const link = data.links.get(row.operation.externalId);
    if (!open.has(row.index) && !(link?.kind === 'record' && !live.has(link.targetId))) continue;
    for (const record of keysOf(row).flatMap(key => candidates.get(key) ?? [])) {
      if (!linkedFromSameFile(linked, record, row) || !fits(record, row)) continue;
      const closeness = postingClosenessOf(row, record);
      if (closeness) edges.push({ operation: row.index, candidate: record.id!, closeness });
    }
  }
  return assignClosest(edges);
}

/** The first day of each account's rows, by the kind of file: `<source>\u0000<account>`. */
function firstDays(rows: readonly Row[]): (row: Row) => string {
  const keyOf = (row: Row) => `${statementSourceOf(row.operation.externalId)}\u0000${row.account?.id}`;
  const days = new Map<string, string>();
  for (const row of rows) {
    const known = days.get(keyOf(row));
    if (!known || row.moment.day < known) days.set(keyOf(row), row.moment.day);
  }
  return row => days.get(keyOf(row)) ?? row.moment.day;
}

/**
 * Postings of purchases an earlier load wrote (#990). Payme shows a TBC card's purchase at its own time first and, 1–5
 * days later, moves it to the night of its posting: the row has a new external id, the old one is gone. When the
 * statement holds the day of a record and none of the rows linked to it, its row was replaced, and the night's row is
 * that purchase: `already`, linked by the commit under the new id. As many rows leave as come, so an equal purchase of
 * those days is still left new. After `matchRecords`: a record no row is linked to goes first.
 */
function matchReplacedRows(
  rows: readonly Row[], decisions: Map<number, Decision>, data: ReviewData, used: Used, linked: LinkedOperations,
): void {
  const firstDayOf = firstDays(rows);
  const undecided = new Set(open(rows, decisions).map(row => row.index));
  const held = (record: Transaction, row: Row) => record.date.slice(0, 10) >= firstDayOf(row);
  const byId = new Map(data.records.map(record => [record.id, record]));
  const rowOf = indexOf(rows);
  for (const [index, edge] of assignPostings(rows, undecided, data, used, linked, held)) {
    used.records.add(edge.candidate);
    if (!undecided.has(index)) continue;
    decisions.set(index, {
      group: 'already', accountId: rowOf(index).account?.id ?? null,
      match: { kind: 'record', id: edge.candidate, source: byId.get(edge.candidate)?.source ?? null, by: by(edge.closeness) },
    });
  }
}

/**
 * A night's row about to be written, when a record of the same amount is dated before the statement begins (#990): its
 * row may have been replaced by this one, or may stand in the days the file does not hold. The two cannot be told apart
 * here, so the user is asked. A record with two rows already has its posting, and one written from a night's row is
 * dated by it: neither is asked about.
 */
function askAboutPostings(
  rows: readonly Row[], undecided: readonly Row[], decisions: Map<number, Decision>, data: ReviewData, used: Used, linked: LinkedOperations,
): void {
  const written = new Map(undecided.flatMap(row => {
    const decision = decisions.get(row.index)!;
    const writes = decision.group === 'new' || (decision.group === 'ask' && decision.reason === 'no_category');
    return writes ? [[row.index, decision] as const] : [];
  }));
  const firstDayOf = firstDays(rows);
  const mayBeReplaced = (record: Transaction, row: Row) => record.date.slice(0, 10) < firstDayOf(row)
    && linksOfSource(linked, record, row).length === 1 && !writtenFromPosting(record);
  for (const [index] of assignPostings(rows, new Set(written.keys()), data, used, linked, mayBeReplaced)) {
    const decision = written.get(index);
    if (!decision) continue;
    decisions.set(index, { group: 'ask', accountId: decision.accountId, reason: 'maybe_bank_copy', category: decision.category });
  }
}

/** The rows give Tashkent time, UTC+5 all year. */
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;

/** A record a statement wrote keeps the moment of its row (`createdAt`): at night, that row was a posting already. */
function writtenFromPosting(record: Transaction): boolean {
  if (record.source !== STATEMENT_SOURCE || !record.createdAt) return false;
  return isPostedAtNight(new Date(Date.parse(record.createdAt) + TASHKENT_OFFSET_MS).toISOString());
}

const typeOf = (operation: StatementOperation): RecordType => (operation.direction === 'debit' ? 'expense' : 'income');

/** What must be equal for a record to be the operation: a statement of thousands of rows looks up only these. */
const recordKey = (accountId: string | undefined, type: string, currency: string, amountMinor: number | undefined) =>
  `${accountId}\u0000${type}\u0000${currency}\u0000${amountMinor}`;

/**
 * The keys a record of the operation may have: its amount in сум, or the purchase's dollars when the record kept them
 * (an Apple Pay payment abroad).
 */
function keysOf(row: Row): string[] {
  const { operation } = row;
  const type = typeOf(operation);
  const keys = [recordKey(row.account?.id, type, operation.currency, operation.amountMinor)];
  if (operation.originalCurrency === 'USD' && operation.originalAmount !== undefined) {
    keys.push(recordKey(row.account?.id, type, 'USD', Math.round(operation.originalAmount * 100)));
  }
  return keys;
}

/**
 * Records already written for the operations — the same account, direction and amount, close in time, or dated up to
 * `MATCH_WINDOW.recordPostingDays` days before a row the bank dated by its posting (#645) — and the history
 * of categories by merchant for the guess: the user's records, plus each row found here under the bank's own name.
 */
function matchRecords(
  rows: readonly Row[], decisions: Map<number, Decision>, records: readonly Transaction[], used: Used, linked: LinkedOperations,
): MerchantHistory {
  const candidates = new Map<string, Transaction[]>();
  for (const record of records) {
    if (!record.id || used.records.has(record.id)) continue;
    const key = recordKey(record.accountId, record.type, record.currency ?? 'UZS', record.amountMinor);
    candidates.set(key, [...(candidates.get(key) ?? []), record]);
  }
  const edges: Edge[] = [];
  for (const row of rows) {
    for (const record of keysOf(row).flatMap(key => candidates.get(key) ?? [])) {
      if (linkedFromSameFile(linked, record, row)) continue;
      const closeness = recordClosenessOf(row, record);
      if (closeness) edges.push({ operation: row.index, candidate: record.id!, closeness });
    }
  }
  const byId = new Map(records.map(record => [record.id, record]));
  const rowOf = indexOf(rows);
  const history: MerchantHistory = new Map();
  for (const record of records) addToHistory(history, record.merchant, record.type, record.categoryId);
  for (const [index, edge] of assignClosest(edges)) {
    const row = rowOf(index);
    const record = byId.get(edge.candidate)!;
    decisions.set(index, {
      group: 'already', accountId: row.account?.id ?? null,
      match: { kind: 'record', id: edge.candidate, source: record.source ?? null, by: by(edge.closeness) },
    });
    if (merchantDiffers(row.operation.merchant, record.merchant)) addToHistory(history, row.operation.merchant, record.type, record.categoryId);
  }
  return history;
}

/**
 * An Apple Pay record is written at the moment of the payment (FT-176): one written later than the bank's row, past the
 * window, is a later payment, not this one (#972). Payme dates a TBC card's purchase by its posting at 00:10–01:00, so
 * without this the night's posting found that day's metro ride or coffee written at 9:00 — and the ride's own posting,
 * a night or two later, was left «new» and written twice. A record typed by hand may be written hours after the payment.
 */
function paidLater(row: Row, record: Transaction): boolean {
  if (record.source !== APPLE_PAY_SOURCE || !record.createdAt) return false;
  return Date.parse(record.createdAt) - row.moment.ms > MATCH_WINDOW.afterMs;
}

/**
 * A purchase in foreign money (see `inForeignMoney`) has no amount in сум to match, so its record is found by the shop:
 * an expense of the same account at the same merchant (`merchantKey`), dated the row's day or up to
 * `MATCH_WINDOW.recordPostingDays` before it — the same purchase written in сум from the bank's statement or by hand
 * (#972: «hostingercom» 155,76 in Payme, 1,9 млн сум from TBC). The closest day goes first; without one, it stays left out.
 */
function matchForeignByMerchant(
  rows: readonly Row[], decisions: Map<number, Decision>, records: readonly Transaction[], used: Used, linked: LinkedOperations,
): void {
  for (const row of rows) {
    const key = merchantKey(row.operation.merchant);
    const daysBefore = (record: Transaction) => dayNumber(row.moment.day) - dayNumber(record.date.slice(0, 10));
    const found = records
      .filter(record => record.id && !used.records.has(record.id) && !linkedFromSameFile(linked, record, row) && record.type === 'expense'
        && record.accountId === row.account?.id && key !== '' && merchantKey(record.merchant ?? '') === key
        && daysBefore(record) >= 0 && daysBefore(record) <= MATCH_WINDOW.recordPostingDays)
      .sort((a, b) => daysBefore(a) - daysBefore(b))[0];
    if (!found?.id) continue;
    used.records.add(found.id);
    decisions.set(row.index, {
      group: 'already', accountId: row.account?.id ?? null,
      match: { kind: 'record', id: found.id, source: found.source ?? null, by: 'day' },
    });
  }
}

/** Records the bank's files wrote (#626, #629): each is written after its operation happened, never before. */
const FROM_THE_BANK: ReadonlySet<string> = new Set([STATEMENT_SOURCE, RECEIPT_SOURCE]);

/**
 * How close a record is to a row. A receipt (#629) gives the payment's own moment, not the bank's posting, so for it
 * (#910): a record of an earlier day is never it (#645 is of statements dated by posting), and a record a statement or
 * a receipt wrote before that moment — past the clocks' drift — is another payment of the same amount: a statement
 * loaded an hour before a transfer cannot hold it. A record the user wrote before the payment is still found by its day.
 */
function recordClosenessOf(row: Row, record: Transaction): Closeness | null {
  const moment = { date: record.date, createdAt: record.createdAt ?? null };
  if (row.operation.source !== 'receipt') {
    if (paidLater(row, record)) return null;
    return closenessOf(row.moment, moment) ?? postedLaterOf(row.moment, moment);
  }
  const written = record.createdAt ? Date.parse(record.createdAt) : NaN;
  const writtenBefore = written < row.moment.ms - MATCH_WINDOW.beforeMs;
  if (writtenBefore && FROM_THE_BANK.has(record.source ?? '')) return null;
  return closenessOf(row.moment, moment);
}

/**
 * The bank names the shop differently from the record — compared as the history keys them (`merchantKey`): «MAKRO 12»
 * found by the record «Makro» is the same merchant, and counting it again would make one record look like two.
 */
const merchantDiffers = (a: string, b: string | undefined) => merchantKey(a) !== merchantKey(b ?? '');

/**
 * A debit of one card and a credit of another for the same amount within minutes: one transfer between them. The two
 * banks may round it a тийин apart (#643), so the amounts may differ by `MATCH_AMOUNT_TOLERANCE_MINOR`; the move is
 * of the debit's amount — what left the card.
 */
function pairTransfers(rows: readonly Row[], decisions: Map<number, Decision>): void {
  const pairable = rows.filter(row => PAIRABLE.has(row.operation.kind) && row.account);
  const credits = pairable.filter(row => row.operation.direction === 'credit');
  const edges: Edge[] = [];
  for (const debit of pairable.filter(row => row.operation.direction === 'debit')) {
    for (const credit of credits) {
      const gapMs = Math.abs(credit.moment.ms - debit.moment.ms);
      const amountGapMinor = amountGapOf(credit.operation.amountMinor, debit.operation.amountMinor);
      if (credit.account!.id === debit.account!.id || amountGapMinor === null) continue;
      if (credit.operation.currency !== debit.operation.currency || gapMs > MATCH_WINDOW.pairMs) continue;
      edges.push({ operation: debit.index, candidate: String(credit.index), closeness: { by: 'time', gapMs }, amountGapMinor });
    }
  }
  const rowOf = indexOf(rows);
  for (const [index, edge] of assignClosest(edges)) {
    const debit = rowOf(index);
    const credit = rowOf(Number(edge.candidate));
    const transfer = transferOf([debit.operation, credit.operation], debit.account!.id, credit.account!.id, 'pair');
    decisions.set(debit.index, { group: 'transfer', transfer });
    decisions.set(credit.index, { group: 'transfer', transfer });
  }
}

/** A move of the first operation's amount and moment: a pair lists its debit first. */
function transferOf(operations: StatementOperation[], fromAccountId: string, toAccountId: string, reason: TransferReason): TransferItem {
  const [first] = operations;
  return { operations, fromAccountId, toAccountId, amountMinor: first.amountMinor, currency: first.currency, occurredAt: first.occurredAt, reason };
}

/** The one visible account of the currency that fits (hidden ones too with `hidden`); null when there is none or more than one. */
function onlyAccount(
  accounts: readonly Account[], except: Account, fits: (account: Account) => boolean, options: { hidden?: boolean } = {},
): Account | null {
  const found = accounts.filter(account =>
    (options.hidden || !account.isHidden) && account.id !== except.id && account.currency === except.currency && fits(account));
  return found.length === 1 ? found[0] : null;
}

/** What is left of a row once nothing in Kapelka is it and no other row pairs it. */
function decide(row: Row, accounts: readonly Account[], context: Parameters<typeof guessCategory>[1]): Decision {
  const { operation } = row;
  const account = row.account!;
  const ask = (reason: AskReason, category: CategoryGuess | null = null): Decision => ({ group: 'ask', accountId: account.id, reason, category });
  const debit = operation.direction === 'debit';

  if (operation.kind === 'cash_withdrawal' && debit) {
    const cash = onlyAccount(accounts, account, candidate => candidate.kind === 'cash');
    return cash ? { group: 'transfer', transfer: transferOf([operation], account.id, cash.id, 'cash_withdrawal') } : ask('no_counterpart');
  }
  if (operation.kind === 'deposit_transfer') {
    // A deposit account is often hidden from the home screen (#972): it is still where the money went
    const deposit = onlyAccount(accounts, account, candidate => DEPOSIT_NAME.test(candidate.name))
      ?? onlyAccount(accounts, account, candidate => DEPOSIT_NAME.test(candidate.name), { hidden: true });
    if (!deposit) return ask('no_counterpart');
    const [from, to] = debit ? [account.id, deposit.id] : [deposit.id, account.id];
    return { group: 'transfer', transfer: transferOf([operation], from, to, 'deposit') };
  }
  if (operation.kind === 'own_transfer') return ask('no_counterpart');
  const type = typeOf(operation);
  if (operation.kind === 'card_transfer') return ask('card_transfer', guessCategory({ merchant: operation.merchant, type, kind: operation.kind }, context));
  const fits = operation.kind === 'purchase' || (!debit && (operation.kind === 'cashback' || operation.kind === 'interest'));
  if (!fits) return ask('unknown_kind');
  const category = guessCategory({ merchant: operation.merchant, type, kind: operation.kind }, context);
  return category ? { group: 'new', accountId: account.id, type, category } : ask('no_category');
}

function collect(rows: readonly Row[], decisions: Map<number, Decision>): StatementReview {
  const review: Omit<StatementReview, 'summary'> = { already: [], new: [], transfer: [], ask: [], skip: [] };
  const sums = { new: emptySum(), transfer: emptySum(), ask: emptySum(), skip: emptySum() };
  const sources: RecordSource[] = [];
  const listed = new Set<TransferItem>();
  for (const { index, operation } of rows) {
    const decision = decisions.get(index)!;
    if (decision.group === 'transfer') {
      // A pair is one move, listed where its first row is
      if (listed.has(decision.transfer)) continue;
      listed.add(decision.transfer);
      review.transfer.push(decision.transfer);
      sums.transfer = { ...sums.transfer, count: sums.transfer.count + 1, debitMinor: sums.transfer.debitMinor + decision.transfer.amountMinor };
      continue;
    }
    if (decision.group === 'already') {
      // Summed by what the rows found, below
      review.already.push({ operation, accountId: decision.accountId, match: decision.match });
      if (decision.match.source && !sources.includes(decision.match.source)) sources.push(decision.match.source);
      continue;
    }
    sums[decision.group] = addRow(sums[decision.group], operation);
    if (decision.group === 'skip') review.skip.push({ operation, reason: decision.reason } satisfies SkipItem);
    else if (decision.group === 'new') {
      review.new.push({ operation, accountId: decision.accountId, type: decision.type, category: decision.category } satisfies NewItem);
    } else review.ask.push({ operation, accountId: decision.accountId, reason: decision.reason, category: decision.category } satisfies AskItem);
  }
  const days = rows.map(row => row.moment.day).sort();
  return {
    ...review,
    summary: {
      operations: rows.length,
      from: days[0] ?? null,
      to: days[days.length - 1] ?? null,
      already: { ...sumTargets(review.already), rows: review.already.length, sources },
      new: sums.new,
      transfer: sums.transfer,
      ask: sums.ask,
      skip: sums.skip,
    },
  };
}

/**
 * The records and moves the rows found, each once (#636): a bank row and its Payme copy, or both rows of a pair of own
 * cards, find one. A target counts by its debit row when one found it — a move's amount, as the transfers keep it —
 * else by its first row.
 */
function sumTargets(items: readonly AlreadyItem[]): GroupSummary {
  const rowOfTarget = new Map<string, StatementOperation>();
  for (const { operation, match } of items) {
    const key = `${match.kind}:${match.id}`;
    const known = rowOfTarget.get(key);
    if (!known || (known.direction !== 'debit' && operation.direction === 'debit')) rowOfTarget.set(key, operation);
  }
  return [...rowOfTarget.values()].reduce(addRow, emptySum());
}

const emptySum = (): GroupSummary => ({ count: 0, debitMinor: 0, creditMinor: 0 });

function addRow(sum: GroupSummary, operation: StatementOperation): GroupSummary {
  return operation.direction === 'debit'
    ? { ...sum, count: sum.count + 1, debitMinor: sum.debitMinor + operation.amountMinor }
    : { ...sum, count: sum.count + 1, creditMinor: sum.creditMinor + operation.amountMinor };
}
