import { randomUUID } from 'crypto';
import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { AppError, NotFoundError, StorageError, ValidationError } from '../../../shared/domain/errors/AppError';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { fromMinor, sumMinor } from '../../../shared/domain/money/money';
import { Transaction } from '../../transaction/domain/transactionEntity';
import { AccountMove } from '../../account/domain/accountMove';
import { RECEIPT_SOURCE, STATEMENT_SOURCE } from '../../transaction/domain/recordSource';
import { StatementConflictError } from '../domain/statementCommitErrors';
import {
  CommitMoveItem, CommitRecordItem, CommitRequest, isReceiptExternalId, parseCommitRequest, statementClientId,
} from '../domain/statementCommit';
import {
  CommitOutcome,
  CommittedAccount,
  CommittedItem,
  EarlierAdjustment,
  PlannedMove,
  PlannedRecord,
  StatementAccount,
  StatementCommitSources,
  StatementCommitStore,
} from '../domain/statementCommitStore';

const logger = getLogger(LogCategory.TRANSACTION);

interface Total {
  count: number;
  amountMinor: number;
}

/** The answer of a commit: everything the screen «Выписка · готово» shows (design/index.md, «Сверка по выписке»). */
export interface CommitStatementResult {
  /** Every record of the request, in its order: what it is now and whether this commit wrote it. */
  records: Array<{ externalId: string; kind: CommittedItem['kind']; id: string; repeat: boolean }>;
  moves: Array<{ externalIds: string[]; kind: CommittedItem['kind']; id: string; repeat: boolean }>;
  /** Written by this commit; 0 and 0 for a commit sent again. */
  written: { records: number; moves: number };
  /** Over every item of the request, written now or before — a commit sent twice answers the same. */
  summary: { expense: Total; income: Total; moves: Total };
  /**
   * The accounts the request names, with their balances after it, in the user's order — for «Сверьте остаток» — and the
   * adjustments of each written after an operation this commit wrote (#976).
   */
  accounts: CommittedAccount[];
}

const totalOf = (amounts: number[]): Total => ({ count: amounts.length, amountMinor: sumMinor(amounts) });

/**
 * `POST /api/statements/commit` (#626): writes what the user accepted of a statement in one action and once. Every item
 * is checked first — the accounts and categories must be the user's, visible and in сум — and a refusal of one writes
 * none. Then one SQLite transaction writes the records (`source: statement`, `clientId` `stmt-…`), the moves and a row
 * of `statement_imports` per operation; an operation written before comes back as a `repeat` of what it became. The
 * balance check is not done here: the client offers the existing adjustment with the balances of the answer.
 */
export class CommitStatementUseCase {
  constructor(private sources: StatementCommitSources, private store: StatementCommitStore) {}

  async execute(input: { userId: string; body: unknown }): Promise<Result<CommitStatementResult>> {
    const request = parseCommitRequest(input.body);
    if (!request.success) return request;
    try {
      const accounts = await this.sources.accounts(input.userId);
      const moves: PlannedMove[] = [];
      for (const [index, item] of request.data.moves.entries()) {
        const planned = this.planMove(input.userId, item, accounts, `moves[${index}]`);
        if (!planned.success) return planned;
        moves.push(planned.data);
      }
      const records: PlannedRecord[] = [];
      for (const item of request.data.records) {
        const planned = await this.planRecord(input.userId, item);
        if (!planned.success) return planned;
        records.push(planned.data);
      }

      const startedAt = new Date();
      const outcome = await this.store.commit(input.userId, { records, moves, matched: request.data.matched });
      const written = {
        records: outcome.records.filter(item => !item.repeat).length,
        moves: outcome.moves.filter(item => !item.repeat).length,
      };
      logger.info('Statement committed', {
        userId: input.userId,
        records: request.data.records.length,
        moves: request.data.moves.length,
        matched: request.data.matched.length,
        writtenRecords: written.records,
        writtenMoves: written.moves,
      });
      return ResultHelper.success({
        records: outcome.records.map(({ externalIds, kind, id, repeat }) => ({ externalId: externalIds[0], kind, id, repeat })),
        moves: outcome.moves.map(({ externalIds, kind, id, repeat }) => ({ externalIds, kind, id, repeat })),
        written,
        summary: summaryOf(request.data),
        accounts: await this.accountsOf(input.userId, request.data, firstWrittenOf(request.data, outcome), startedAt),
      });
    } catch (error) {
      if (error instanceof StatementConflictError) {
        logger.info('Statement commit refused', { userId: input.userId, reason: error.reason });
        return ResultHelper.failure(error);
      }
      logger.error('Failed to commit a statement', error as Error);
      return ResultHelper.failure(new StorageError('Failed to commit the statement'));
    }
  }

  /**
   * A transfer as `CreateMoveUseCase` checks one: the user's accounts, one currency — сум, as the statement's. A hidden
   * one takes it too (#974): hiding is about the home screen, and money paid into a hidden deposit still went there.
   */
  private planMove(userId: string, item: CommitMoveItem, accounts: StatementAccount[], at: string): Result<PlannedMove, AppError> {
    const pick = (accountId: string, field: string): Result<StatementAccount, AppError> => {
      const account = accounts.find(candidate => candidate.id === accountId);
      if (!account) return ResultHelper.failure(new NotFoundError('Account', accountId));
      if (account.currency !== 'UZS') {
        return ResultHelper.failure(new ValidationError(`The amount is in UZS, the account «${account.name}» is in ${account.currency}`, field));
      }
      if (item.date < account.openingDate) {
        return ResultHelper.failure(new ValidationError(
          `${at}.date is before the opening date of «${account.name}» (${account.openingDate})`, `${at}.date`
        ));
      }
      return ResultHelper.success(account);
    };
    const from = pick(item.fromAccountId, `${at}.fromAccountId`);
    if (!from.success) return from;
    const to = pick(item.toAccountId, `${at}.toAccountId`);
    if (!to.success) return to;
    return ResultHelper.success({
      externalIds: item.externalIds,
      move: {
        id: randomUUID(), userId, kind: 'transfer', fromAccountId: from.data.id, toAccountId: to.data.id,
        fromAmountMinor: item.amountMinor, toAmountMinor: item.amountMinor, dealRateMinor: null, cbuRateMinor: null,
        // The bank's moment, not now: the rule of the opening day (FT-163) decides on which account it counts
        date: item.date, note: item.note, createdAt: new Date(item.occurredAt), deletedAt: null,
      },
    });
  }

  /** A record checked and resolved as every writer's is; then it gets the operation's `clientId`. */
  private async planRecord(userId: string, item: CommitRecordItem): Promise<Result<PlannedRecord>> {
    const record: Transaction = {
      userId,
      type: item.type,
      semanticType: item.type,
      amountMinor: item.amountMinor,
      amount: fromMinor(item.amountMinor),
      accountId: item.accountId,
      categoryId: item.categoryId,
      category: '',
      currency: 'UZS',
      date: item.date,
      // The bank's moment (FT-163): an operation before the opening balance was entered is in that balance already
      createdAt: new Date(item.occurredAt).toISOString(),
      description: item.note ?? item.merchant ?? '',
      ...(item.merchant && { merchant: item.merchant }),
      needsReview: false,
      // A receipt shared to the app (#629) is its own source; a statement's row is `statement`
      source: isReceiptExternalId(item.externalId) ? RECEIPT_SOURCE : STATEMENT_SOURCE,
    };
    const prepared = await this.sources.prepareRecord(record);
    if (!prepared.success) return prepared;
    return ResultHelper.success({
      externalId: item.externalId,
      transaction: { ...prepared.data, clientId: statementClientId(item.externalId) },
    });
  }

  private async accountsOf(
    userId: string, request: CommitRequest, firstWritten: Map<string, number>, startedAt: Date,
  ): Promise<CommittedAccount[]> {
    const named = new Set([
      ...request.records.map(record => record.accountId),
      ...request.moves.flatMap(move => [move.fromAccountId, move.toAccountId]),
    ]);
    const adjustments = firstWritten.size > 0 && this.sources.moves
      ? (await this.sources.moves(userId)).filter(move => move.kind === 'adjustment' && move.deletedAt === null)
      : [];
    return (await this.sources.balances(userId))
      .filter(account => named.has(account.id))
      .map(({ id, name, currency, balanceMinor }) => ({
        id, name, currency, balanceMinor,
        earlierAdjustments: earlierAdjustmentsOf(adjustments, id, firstWritten.get(id), startedAt),
      }));
  }
}

/**
 * The moment of the earliest operation this commit wrote, per account it touches (#976). A repeat — written before —
 * changes no balance now, so it does not count.
 */
function firstWrittenOf(request: CommitRequest, outcome: CommitOutcome): Map<string, number> {
  const first = new Map<string, number>();
  const note = (accountId: string, occurredAt: string) => {
    const ms = Date.parse(occurredAt);
    if (Number.isNaN(ms)) return;
    const known = first.get(accountId);
    if (known === undefined || ms < known) first.set(accountId, ms);
  };
  request.records.forEach((record, index) => {
    if (outcome.records[index]?.repeat === false) note(record.accountId, record.occurredAt);
  });
  request.moves.forEach((move, index) => {
    if (outcome.moves[index]?.repeat !== false) return;
    note(move.fromAccountId, move.occurredAt);
    note(move.toAccountId, move.occurredAt);
  });
  return first;
}

/**
 * The account's adjustments written after `from` and before this commit, newest first: the balance typed for each
 * already held an operation written only now.
 */
function earlierAdjustmentsOf(
  adjustments: AccountMove[], accountId: string, from: number | undefined, startedAt: Date,
): EarlierAdjustment[] {
  if (from === undefined) return [];
  return adjustments
    .filter(move => move.toAccountId === accountId && move.createdAt.getTime() > from && move.createdAt < startedAt)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map(move => ({ id: move.id, date: move.date, amountMinor: move.toAmountMinor, createdAt: move.createdAt.toISOString() }));
}

function summaryOf(request: CommitRequest): CommitStatementResult['summary'] {
  const amountsOf = (type: CommitRecordItem['type']) => request.records.filter(record => record.type === type).map(record => record.amountMinor);
  return {
    expense: totalOf(amountsOf('expense')),
    income: totalOf(amountsOf('income')),
    moves: totalOf(request.moves.map(move => move.amountMinor)),
  };
}
