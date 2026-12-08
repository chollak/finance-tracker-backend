import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { StorageError, ValidationError } from '../../../shared/domain/errors/AppError';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { todayDateOnly } from '../../../shared/domain/dates/dateOnly';
import { summarizeAccounts } from '../../account/application/accountBook';
import { PeriodTotalsService } from '../../transaction/application/periodTotalsService';
import { UserSettings } from '../../user/domain/userSettings';
import { needsReset, SyncAccount, SyncCategory, SyncDeleted, SyncMove, SyncRecord } from '../domain/syncChanges';
import { SyncPreparation, SyncSnapshot, SyncStore, SyncUsdRate } from '../domain/syncStore';

const logger = getLogger(LogCategory.DATABASE);

export const SYNC_DEFAULT_LIMIT = 500;
export const SYNC_MAX_LIMIT = 2000;
/** A snapshot this long is a warning: under WAL (#827) it no longer holds back writes, but it keeps `-wal` from shrinking. */
export const SYNC_SLOW_SNAPSHOT_MS = 1000;

/** On the last page: the numbers the phone checks its own sums of the copy against, from the same snapshot. */
export interface SyncChecks {
  cursor: number;
  accounts: Array<{ id: string; balanceMinor: number }>;
  totalMinor: number;
  month: { from: string; to: string; incomeMinor: number; expenseMinor: number; needsReviewCount: number };
}

/** `GET /api/sync` (ios-offline-sync.md, «Маршрут»). */
export interface SyncAnswer {
  epoch: string;
  cursor: number;
  hasMore: boolean;
  reset: boolean;
  transactions: SyncRecord[];
  accounts: SyncAccount[];
  moves: SyncMove[];
  categories: SyncCategory[];
  deleted: SyncDeleted[];
  settings: UserSettings;
  usdRate: SyncUsdRate;
  /** Only on the last page (`hasMore: false`) of an answer without `reset`; null otherwise. */
  checks: SyncChecks | null;
}

interface SyncQuery {
  since: number;
  epoch: string | undefined;
  limit: number;
}

/** A whole number written in digits, or undefined when not sent; anything else — a list, a sign, a fraction — is null. */
function wholeNumber(value: unknown): number | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function parseQuery(query: Record<string, unknown>): Result<SyncQuery, ValidationError> {
  const since = wholeNumber(query.since);
  if (since === null) return ResultHelper.failure(new ValidationError('since must be a whole number, 0 or more', 'since'));
  const limit = wholeNumber(query.limit);
  if (limit === null || (limit !== undefined && (limit < 1 || limit > SYNC_MAX_LIMIT))) {
    return ResultHelper.failure(new ValidationError(`limit must be a whole number from 1 to ${SYNC_MAX_LIMIT}`, 'limit'));
  }
  // A missing or empty epoch is not an error: with a cursor past 0 it is a reset (needsReset)
  const epoch = typeof query.epoch === 'string' ? query.epoch : undefined;
  if (query.epoch !== undefined && epoch === undefined) {
    return ResultHelper.failure(new ValidationError('epoch must be given once', 'epoch'));
  }
  return ResultHelper.success({ since: since ?? 0, epoch, limit: limit ?? SYNC_DEFAULT_LIMIT });
}

/** The first and the last day of the month of `today` (YYYY-MM-DD): the month of `checks`. */
export function monthOf(today: string): { from: string; to: string } {
  const [year, month] = today.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const prefix = today.slice(0, 7);
  return { from: `${prefix}-01`, to: `${prefix}-${String(lastDay).padStart(2, '0')}` };
}

/**
 * The changes of the copy after the phone's cursor, a page at a time (#480). Before the snapshot, through the app's
 * connection, what is missing is made — «Карта», the starter categories — so it comes in the answer as an ordinary
 * change. Then one snapshot: the counter, the page, the settings and the rate, and on the last page the checks.
 */
export class GetSyncChangesUseCase {
  constructor(
    private store: SyncStore,
    private prepare: SyncPreparation,
    private now: () => Date = () => new Date()
  ) {}

  async execute(input: { userId: string; query: Record<string, unknown> }): Promise<Result<SyncAnswer>> {
    const query = parseQuery(input.query);
    if (!query.success) return ResultHelper.failure(query.error);

    try {
      await this.prepare(input.userId);
      return ResultHelper.success(await this.read(input.userId, query.data));
    } catch (error) {
      logger.error('Sync read failed', error as Error);
      return ResultHelper.failure(new StorageError('Failed to read changes'));
    }
  }

  private async read(userId: string, query: SyncQuery): Promise<SyncAnswer> {
    let startedAt = 0;
    const answer = await this.store.snapshot(snapshot => {
      startedAt = Date.now();
      return this.answerFrom(snapshot, userId, query);
    });
    const durationMs = Date.now() - startedAt;
    const shape = { durationMs, rows: rowsOf(answer), hasMore: answer.hasMore, reset: answer.reset };
    if (durationMs > SYNC_SLOW_SNAPSHOT_MS) logger.warn('Sync snapshot was slow: writes waited for it', shape);
    else logger.debug('Sync snapshot read', shape);
    return answer;
  }

  private async answerFrom(snapshot: SyncSnapshot, userId: string, query: SyncQuery): Promise<SyncAnswer> {
    const counter = await snapshot.counter();
    const [settings, usdRate] = [await snapshot.settings(userId), await snapshot.usdRate(userId)];
    const empty = { transactions: [], accounts: [], moves: [], categories: [], deleted: [] };

    if (needsReset(query.since, query.epoch, counter)) {
      return { epoch: counter.epoch, cursor: 0, hasMore: false, reset: true, ...empty, settings, usdRate, checks: null };
    }

    const page = await snapshot.changes(userId, query.since, counter.seq, query.limit);
    const { lastSeq, hasMore, ...lists } = page;
    // The counter is the database's: the numbers after the user's last change may all be someone else's, and a cursor
    // of the last row would never reach S — the checks would never come, the phone would read the same range again
    const cursor = hasMore ? lastSeq : counter.seq;
    const checks = hasMore ? null : await this.checks(snapshot, userId, counter.seq, usdRate);
    return { epoch: counter.epoch, cursor, hasMore, reset: false, ...lists, settings, usdRate, checks };
  }

  /** Balances, the total and the month by the server's formulas, from the snapshot the page came from. */
  private async checks(snapshot: SyncSnapshot, userId: string, cursor: number, usdRate: SyncUsdRate): Promise<SyncChecks> {
    const rate = usdRate.effective;
    const summary = summarizeAccounts(await snapshot.accounts(userId), await snapshot.balanceChanges(userId), rate);
    const month = monthOf(todayDateOnly(this.now()));
    const totals = await new PeriodTotalsService({ effectiveUsdRate: async () => rate })
      .summarize(userId, await snapshot.recordsBetween(userId, month.from, month.to));
    return {
      cursor,
      accounts: summary.accounts.map(account => ({ id: account.id, balanceMinor: account.balanceMinor })),
      totalMinor: summary.totalMinor,
      month: {
        ...month,
        incomeMinor: totals.incomeMinor,
        expenseMinor: totals.expenseMinor,
        needsReviewCount: totals.needsReview.count,
      },
    };
  }
}

const rowsOf = (answer: SyncAnswer): number =>
  answer.transactions.length + answer.accounts.length + answer.moves.length + answer.categories.length + answer.deleted.length;
