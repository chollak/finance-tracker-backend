import { DataSource, In, IsNull } from 'typeorm';
import { AccountMove as AccountMoveEntity } from '../../../shared/infrastructure/database/entities/AccountMove';
import { StatementImport } from '../../../shared/infrastructure/database/entities/StatementImport';
import { Transaction as TransactionEntity } from '../../../shared/infrastructure/database/entities/Transaction';
import { SqliteTransactionRepository } from '../../transaction/infrastructure/persistence/SqliteTransactionRepository';
import { CommitOutcome, CommittedItem, PlannedMove, PlannedRecord, StatementCommitStore } from '../domain/statementCommitStore';
import { ImportedTarget } from '../domain/statementLedger';
import { StatementConflictError } from '../domain/statementCommitErrors';
import { CommitMatchItem } from '../domain/statementCommit';
import { chunksOf, findImportedIn } from './SqliteStatementImportLedger';
import { APPLE_PAY_SOURCE } from '../../transaction/domain/recordSource';
import { GUESSED_FARE_MERCHANT, pairGuessedFares } from '../domain/guessedFare';

/**
 * The move an earlier commit made of these operations, or undefined if none was written. An operation written as a
 * record, or a pair split between two moves, is a conflict: thrown inside the transaction, it writes and links nothing.
 */
function earlierMoveOf(externalIds: string[], imported: ReadonlyMap<string, ImportedTarget>): ImportedTarget | undefined {
  let earlier: ImportedTarget | undefined;
  for (const externalId of externalIds) {
    const linked = imported.get(externalId);
    if (!linked) continue;
    if (linked.kind !== 'move') throw new StatementConflictError('taken_as_record', externalId);
    if (earlier && earlier.targetId !== linked.targetId) throw new StatementConflictError('in_two_moves', externalId);
    earlier = linked;
  }
  return earlier;
}

/** Rows per INSERT: a record takes about 28 parameters, SQLite at most 32 766 in a statement. */
const INSERT_CHUNK = 500;

/** Promises that run one after another: two commits at once would mix their BEGINs on the one connection. */
class Queue {
  private last: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.last.then(task, task);
    this.last = result.catch(() => undefined);
    return result;
  }
}

type Plan = { records: PlannedRecord[]; moves: PlannedMove[]; matched?: CommitMatchItem[] };

interface Link {
  externalId: string;
  kind: 'record' | 'move';
  targetId: string;
}

/**
 * The commit of a statement (#626) on a connection of its own (`createWriteDataSource`), opened at the first commit:
 * `BEGIN IMMEDIATE` there takes SQLite's write lock at once — a second commit, of this process or another, waits for
 * it (`busy_timeout`) and then sees what the first wrote — and nothing of other requests runs inside it, as it would on
 * the app's shared connection (FT-106). One commit at a time on it. The records go through the transaction module's
 * own repository, built over this connection; the change-number triggers (#480) number them as any write.
 */
export class SqliteStatementCommitStore implements StatementCommitStore {
  private queue = new Queue();
  private connection?: Promise<DataSource>;

  constructor(private openConnection: () => DataSource) {}

  commit(userId: string, plan: Plan): Promise<CommitOutcome> {
    return this.queue.run(async () => {
      const dataSource = await this.dataSource();
      await dataSource.query('BEGIN IMMEDIATE');
      try {
        const outcome = await this.write(dataSource, userId, plan);
        await dataSource.query('COMMIT');
        return outcome;
      } catch (error) {
        await dataSource.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    });
  }

  /** Closes the connection, if a commit opened it. */
  async close(): Promise<void> {
    const connection = this.connection;
    this.connection = undefined;
    const dataSource = await connection?.catch(() => undefined);
    if (dataSource?.isInitialized) await dataSource.destroy();
  }

  private dataSource(): Promise<DataSource> {
    if (!this.connection) {
      const dataSource = this.openConnection();
      this.connection = dataSource.initialize().catch(error => {
        this.connection = undefined;
        throw error;
      });
    }
    return this.connection;
  }

  private async write(dataSource: DataSource, userId: string, plan: Plan): Promise<CommitOutcome> {
    const matched = plan.matched ?? [];
    const named = [
      ...plan.records.map(record => record.externalId), ...plan.moves.flatMap(move => move.externalIds),
      ...matched.map(match => match.externalId),
    ];
    const imported = await findImportedIn(dataSource.getRepository(StatementImport), userId, named);
    const byClientId = await this.recordsByClientId(dataSource, userId, plan.records.map(record => record.transaction.clientId!));
    const links: Link[] = [];

    const earlierRecords = plan.records.map((planned): ImportedTarget | undefined => {
      const linked = imported.get(planned.externalId);
      if (linked?.kind === 'move') throw new StatementConflictError('taken_as_move', planned.externalId);
      if (linked) return linked;
      const recordId = byClientId.get(planned.transaction.clientId!);
      if (!recordId) return undefined;
      // A record found by its clientId alone gets its link now, so the review sees it as written
      links.push({ externalId: planned.externalId, kind: 'record', targetId: recordId });
      return { kind: 'record', targetId: recordId };
    });
    // A fare the phone chose at the bank's moment (#982) becomes the bank's row: written over, not written twice
    const fares = await this.guessedFaresFor(dataSource, userId, plan, earlierRecords);
    const newRecords = plan.records.filter((_, index) => !earlierRecords[index] && !fares.has(index));

    const newMoves: PlannedMove[] = [];
    const moves: CommittedItem[] = plan.moves.map(planned => {
      const earlier = earlierMoveOf(planned.externalIds, imported);
      if (earlier) {
        // The other operation of a pair, not linked yet, goes to what the first became
        for (const externalId of planned.externalIds) {
          if (!imported.has(externalId)) links.push({ externalId, ...earlier });
        }
        return { externalIds: planned.externalIds, kind: earlier.kind, id: earlier.targetId, repeat: true };
      }
      newMoves.push(planned);
      for (const externalId of planned.externalIds) links.push({ externalId, kind: 'move', targetId: planned.move.id });
      return { externalIds: planned.externalIds, kind: 'move', id: planned.move.id, repeat: false };
    });

    const recordIds: string[] = [];
    const repository = new SqliteTransactionRepository(dataSource);
    for (const chunk of chunksOf(newRecords.map(planned => planned.transaction), INSERT_CHUNK)) {
      recordIds.push(...(await repository.createMany(chunk, { keepCreatedAt: true })));
    }
    const newRecordIds = new Map(newRecords.map((planned, index) => [planned.externalId, recordIds[index]]));
    links.push(...newRecords.map(planned => ({ externalId: planned.externalId, kind: 'record' as const, targetId: newRecordIds.get(planned.externalId)! })));
    for (const [index, recordId] of fares) {
      const { transaction } = plan.records[index];
      await repository.update(recordId, {
        amountMinor: transaction.amountMinor, categoryId: transaction.categoryId, merchant: transaction.merchant ?? '',
        description: transaction.description, date: transaction.date, needsReview: false,
      });
      links.push({ externalId: plan.records[index].externalId, kind: 'record', targetId: recordId });
    }
    const records: CommittedItem[] = plan.records.map((planned, index) => {
      const fare = fares.get(index);
      if (fare) return { externalIds: [planned.externalId], kind: 'record', id: fare, repeat: false };
      const earlier = earlierRecords[index];
      return earlier
        ? { externalIds: [planned.externalId], kind: earlier.kind, id: earlier.targetId, repeat: true }
        : { externalIds: [planned.externalId], kind: 'record', id: newRecordIds.get(planned.externalId)!, repeat: false };
    });

    for (const chunk of chunksOf(newMoves.map(planned => planned.move), INSERT_CHUNK)) {
      await dataSource.createQueryBuilder().insert().into(AccountMoveEntity).values(chunk).updateEntity(false).execute();
    }
    links.push(...await this.ownMatches(dataSource, userId, matched.filter(match => !imported.has(match.externalId))));
    for (const chunk of chunksOf(links.map(link => ({ userId, ...link })), INSERT_CHUNK)) {
      await dataSource.createQueryBuilder().insert().into(StatementImport).values(chunk).updateEntity(false).execute();
    }
    return { records, moves };
  }

  /**
   * The guessed fares (#982) and payments written with 0 (#986) the commit's new expenses write over: the user's
   * «Проезд» of Apple Pay, or its record with no amount, on the same account
   * within minutes of the bank's moment, not linked to an operation by an earlier commit nor by this one's «уже есть».
   * Index in `plan.records` → the record's id.
   */
  private async guessedFaresFor(
    dataSource: DataSource, userId: string, plan: Plan, earlierRecords: ReadonlyArray<ImportedTarget | undefined>,
  ): Promise<Map<number, string>> {
    const rows = plan.records
      .map((planned, index) => ({ planned, index }))
      .filter(({ planned, index }) => !earlierRecords[index] && planned.transaction.type === 'expense' && planned.transaction.accountId)
      .map(({ planned, index }) => ({ index, accountId: planned.transaction.accountId!, occurredAt: planned.transaction.createdAt! }));
    if (rows.length === 0) return new Map();
    const fares = await dataSource.getRepository(TransactionEntity).find({
      select: { id: true, accountId: true, createdAt: true },
      // A payment written with 0 (#986) awaits the bank's amount the same way, whatever its merchant
      where: [GUESSED_FARE_MERCHANT, null].map(merchant => ({
        userId, source: APPLE_PAY_SOURCE, type: 'expense' as const, isArchived: false, deletedAt: IsNull(),
        ...(merchant ? { merchant } : { amountMinor: 0 }),
      })),
    });
    if (fares.length === 0) return new Map();
    const taken = new Set((plan.matched ?? []).filter(match => match.kind === 'record').map(match => match.targetId));
    for (const chunk of chunksOf(fares.map(fare => fare.id))) {
      const linked = await dataSource.getRepository(StatementImport).find({ select: { targetId: true }, where: { userId, kind: 'record', targetId: In(chunk) } });
      for (const link of linked) taken.add(link.targetId);
    }
    return pairGuessedFares(rows, fares.filter(fare => !taken.has(fare.id)));
  }

  /** The «уже есть» pairs (#919) whose record or move is the user's: another's id links nothing. */
  private async ownMatches(dataSource: DataSource, userId: string, matched: CommitMatchItem[]): Promise<Link[]> {
    const owned = new Set<string>();
    const ids = (kind: Link['kind']) => [...new Set(matched.filter(match => match.kind === kind).map(match => match.targetId))];
    for (const chunk of chunksOf(ids('record'))) {
      const rows = await dataSource.getRepository(TransactionEntity).find({ select: { id: true }, where: { userId, id: In(chunk) } });
      for (const row of rows) owned.add(`record:${row.id}`);
    }
    for (const chunk of chunksOf(ids('move'))) {
      const rows = await dataSource.getRepository(AccountMoveEntity).find({ select: { id: true }, where: { userId, id: In(chunk) } });
      for (const row of rows) owned.add(`move:${row.id}`);
    }
    return matched
      .filter(match => owned.has(`${match.kind}:${match.targetId}`))
      .map(({ externalId, kind, targetId }) => ({ externalId, kind, targetId }));
  }

  /** Records of the user with these client ids, deleted ones too: by client id → record id. */
  private async recordsByClientId(dataSource: DataSource, userId: string, clientIds: string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const chunk of chunksOf(clientIds)) {
      const rows = await dataSource.getRepository(TransactionEntity).find({
        select: { id: true, clientId: true },
        where: { userId, clientId: In(chunk) },
      });
      for (const row of rows) if (row.clientId) found.set(row.clientId, row.id);
    }
    return found;
  }
}
