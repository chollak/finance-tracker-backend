import { randomUUID } from 'crypto';
import { DataSource, IsNull, Not, Repository, SelectQueryBuilder } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { AppDataSource } from '../../../../shared/infrastructure/database/database.config';
import { Transaction as TransactionEntity, TransactionType } from '../../../../shared/infrastructure/database/entities/Transaction';
import { Account as AccountEntity } from '../../../../shared/infrastructure/database/entities/Account';
import { TransactionRepository } from '../../domain/transactionRepository';
import { Transaction } from '../../domain/transactionEntity';
import { normalizeSemanticType } from '../../domain/transactionSemanticType';
import { normalizeNeedsReview } from '../../domain/transactionEntity';
import { fromMinor, minorOf, toMinor } from '../../../../shared/domain/money/money';
import { isRecordCurrency, isRecordSource } from '../../domain/recordSource';
import { searchKey } from '../../../../shared/domain/text/searchKey';
import { HistoryAmount, HistoryCursor, HistoryFilters, HistoryPage, recordSearchText } from '../../domain/transactionHistory';
import { createLogger, LogCategory } from '../../../../shared/infrastructure/logging';

const logger = createLogger(LogCategory.DATABASE);

/** «50%» is searched as text: LIKE wildcards in the query are escaped. */
function likeContains(key: string): string {
  return `%${key.replace(/[\\%_]/g, char => `\\${char}`)}%`;
}

/** createdAt as SQLite stores it and as an ISO cursor carries it, compared in one format. */
const CREATED_AT = "strftime('%Y-%m-%d %H:%M:%f', transaction.createdAt)";

export class SqliteTransactionRepository implements TransactionRepository {
  private repository: Repository<TransactionEntity>;
  private accounts: Repository<AccountEntity>;

  constructor(dataSource: DataSource = AppDataSource) {
    this.repository = dataSource.getRepository(TransactionEntity);
    this.accounts = dataSource.getRepository(AccountEntity);
  }

  /**
   * Records come with their category, so readers get its current name. Deleted records (FT-105) are
   * left out unless asked for: every reader — history, balances, analytics, the bot, the weekly
   * review, export, learning — goes through here.
   */
  private query(options: { includeDeleted?: boolean } = {}): SelectQueryBuilder<TransactionEntity> {
    const builder = this.repository.createQueryBuilder('transaction')
      .leftJoinAndSelect('transaction.categoryRef', 'category');
    return options.includeDeleted ? builder.where('1 = 1') : builder.where('transaction.deletedAt IS NULL');
  }

  /**
   * The row of a record to insert, its id made here: one statement of many rows reads no generated id back. Its
   * `createdAt` is the moment of the insert, unless the writer keeps the record's own (`keepCreatedAt`).
   */
  private rowOf(transaction: Transaction, keepCreatedAt = false): TransactionEntity {
    if (!transaction.categoryId) {
      throw new Error('A transaction needs categoryId; resolve the category before creating it (FT-099)');
    }
    if (!transaction.accountId) {
      throw new Error('A transaction needs accountId; resolve the account before creating it (FT-101)');
    }
    return this.repository.create({
      id: randomUUID(),
      amountMinor: minorOf(transaction),
      type: transaction.type === 'income' ? TransactionType.INCOME : TransactionType.EXPENSE,
      semanticType: normalizeSemanticType(transaction.semanticType, transaction.type),
      needsReview: normalizeNeedsReview(transaction.needsReview),
      description: transaction.description,
      date: transaction.date,
      merchant: transaction.merchant,
      searchText: recordSearchText(transaction),
      confidence: transaction.confidence,
      originalText: transaction.originalText,
      originalParsing: transaction.originalParsing ? JSON.stringify(transaction.originalParsing) : undefined,
      userId: transaction.userId,
      categoryId: transaction.categoryId,
      accountId: transaction.accountId,
      currency: transaction.currency ?? 'UZS',
      source: transaction.source ?? null,
      clientId: transaction.clientId ?? null,
      isArchived: transaction.isArchived ?? false,
      ...(keepCreatedAt && transaction.createdAt ? { createdAt: new Date(transaction.createdAt) } : {}),
    });
  }

  async create(transaction: Transaction): Promise<Transaction> {
    const [id] = await this.createMany([transaction]);
    // The row is in: a read back that fails must not make it a failed create (#299) — the record would stay written
    // with no one knowing its id
    const stored = await this.findByIdIncludingArchived(id).catch((error: unknown) => {
      // The id and the kind of the cause, never the record's fields: they are the user's words and amounts (#269,
      // #441). Not the error's message either: SQLite's may quote the statement, the record's values with it (#618)
      logger.warn('A record is in but could not be read back: answered with what was written', {
        transactionId: id,
        ...readBackCause(error),
      });
      return null;
    });
    return stored ?? { ...transaction, id };
  }

  /**
   * One `INSERT … VALUES (…), (…)` (#608): SQLite runs a statement in a transaction of its own, so the records are in
   * all together or not at all — a row the database refuses, a lock not waited out, a process stopped during it. Not
   * `BEGIN…COMMIT` on the connection: SQLite gives TypeORM one connection, shared by every request, so another
   * request's queries would run inside such a transaction, and its rollback would take their writes back too (FT-106).
   * Nothing is read after it (`updateEntity(false)`): a read that failed would make a write that is in look failed.
   *
   * The limit: SQLite takes at most 32 766 parameters in a statement, a record takes one per column (about 28), so a
   * phrase can write about 1 170 records in one go (#618). A phrase names a handful; one that named more would fail
   * whole, writing nothing.
   *
   * `keepCreatedAt`: a record of a bank statement keeps the moment the bank made it (#626), so the rule of the opening
   * day (FT-163, `countsInBalance`) tells what was in the opening balance; every other writer writes now.
   */
  async createMany(transactions: Transaction[], options: { keepCreatedAt?: boolean } = {}): Promise<string[]> {
    if (transactions.length === 0) return [];
    const rows = transactions.map(transaction => this.rowOf(transaction, options.keepCreatedAt));
    await this.repository.createQueryBuilder()
      .insert()
      .into(TransactionEntity)
      .values(rows)
      .updateEntity(false)
      .execute();
    return rows.map(row => row.id);
  }

  async findById(id: string): Promise<Transaction | null> {
    const entity = await this.query()
      .andWhere('transaction.id = :id', { id })
      .andWhere('transaction.isArchived = :isArchived', { isArchived: false })
      .getOne();

    return entity ? this.mapToTransaction(entity) : null;
  }

  /**
   * Deletes softly (FT-105); `restore` brings the record back. One `UPDATE … WHERE deleted_at IS NULL` (#383): of two
   * deletes of one record at once only one changes the row, and only it answers true.
   */
  async delete(id: string): Promise<boolean> {
    const result = await this.repository.update({ id, deletedAt: IsNull() }, { deletedAt: new Date() });
    return result.affected === 1;
  }

  /** One `UPDATE … WHERE deleted_at IS NOT NULL` (#383), as `delete`: of two restores at once only one answers true. */
  async restore(id: string): Promise<boolean> {
    const result = await this.repository.update({ id, deletedAt: Not(IsNull()) }, { deletedAt: null });
    return result.affected === 1;
  }

  async findByClientId(userId: string, clientId: string): Promise<Transaction[]> {
    const prefix = `${clientId}:`;
    const entities = await this.query({ includeDeleted: true })
      .andWhere('transaction.userId = :userId', { userId })
      .andWhere('(transaction.clientId = :clientId OR substr(transaction.clientId, 1, :length) = :prefix)', {
        clientId, prefix, length: prefix.length,
      })
      .getMany();
    const index = (record: Transaction) => Number(record.clientId === clientId ? 0 : record.clientId!.slice(prefix.length));
    return entities.map(entity => this.mapToTransaction(entity)).sort((a, b) => index(a) - index(b));
  }

  /**
   * The user's records history filters find (FT-107), not archived, not deleted. Every word of a search
   * (FT-116, SearchField.md) is matched in the note or merchant (`search_text`), the category's current name
   * (`name_key`, kept by the category module) or the account's name — so a renamed category is found by its
   * new name at once — and the digits start the amount in whole сум or dollars.
   */
  private async historyQuery(userId: string, filters: HistoryFilters): Promise<SelectQueryBuilder<TransactionEntity>> {
    const builder = this.query()
      .andWhere('transaction.userId = :userId', { userId })
      .andWhere('transaction.isArchived = :isArchived', { isArchived: false });

    const { search } = filters;
    if (search) {
      // Account names are few and kept as typed: matched in code, where Cyrillic case folds
      const accountKeys = search.words.length > 0
        ? (await this.accounts.find({ where: { userId }, select: { id: true, name: true } }))
          .map(account => ({ id: account.id, key: searchKey(account.name) }))
        : [];
      search.words.forEach((word, index) => {
        const accountIds = accountKeys.filter(account => account.key.includes(word)).map(account => account.id);
        const matches = [
          `transaction.searchText LIKE :word${index} ESCAPE '\\'`,
          `category.nameKey LIKE :word${index} ESCAPE '\\'`,
          ...(accountIds.length > 0 ? [`transaction.accountId IN (:...wordAccounts${index})`] : []),
        ];
        builder.andWhere(`(${matches.join(' OR ')})`, {
          [`word${index}`]: likeContains(word),
          ...(accountIds.length > 0 ? { [`wordAccounts${index}`]: accountIds } : {}),
        });
      });
      if (search.amountDigits) {
        // Whole сум or dollars: minor units are hundredths, and integer division drops them
        builder.andWhere('CAST(transaction.amountMinor / 100 AS TEXT) LIKE :amountPrefix', { amountPrefix: `${search.amountDigits}%` });
      }
    }
    if (filters.categoryIds?.length) builder.andWhere('transaction.categoryId IN (:...categoryIds)', { categoryIds: filters.categoryIds });
    if (filters.accountIds?.length) builder.andWhere('transaction.accountId IN (:...accountIds)', { accountIds: filters.accountIds });
    if (filters.type) {
      builder.andWhere('transaction.type = :type', { type: filters.type === 'income' ? TransactionType.INCOME : TransactionType.EXPENSE });
    }
    // «Проверить» (#765): the records the parse was unsure of
    if (filters.needsReview) builder.andWhere('transaction.needsReview = :needsReview', { needsReview: true });
    // By the day: older records may keep a full moment in `date` (written before FT-100)
    if (filters.from) builder.andWhere('substr(transaction.date, 1, 10) >= :from', { from: filters.from });
    if (filters.to) builder.andWhere('substr(transaction.date, 1, 10) <= :to', { to: filters.to });
    return builder;
  }

  /**
   * One page of history (FT-107), ordered by date, creation time and id, newest first; the cursor is where
   * the previous page ended.
   */
  async findHistory(userId: string, filters: HistoryFilters, cursor: HistoryCursor | null, limit: number): Promise<HistoryPage> {
    const builder = await this.historyQuery(userId, filters);
    if (cursor) {
      builder.andWhere(
        `(transaction.date < :cursorDate
          OR (transaction.date = :cursorDate AND ${CREATED_AT} < strftime('%Y-%m-%d %H:%M:%f', :cursorCreatedAt))
          OR (transaction.date = :cursorDate AND ${CREATED_AT} = strftime('%Y-%m-%d %H:%M:%f', :cursorCreatedAt) AND transaction.id < :cursorId))`,
        { cursorDate: cursor.date, cursorCreatedAt: cursor.createdAt, cursorId: cursor.id }
      );
    }

    const entities = await builder
      .orderBy('transaction.date', 'DESC')
      .addOrderBy('transaction.createdAt', 'DESC')
      .addOrderBy('transaction.id', 'DESC')
      .limit(limit + 1)
      .getMany();

    const items = entities.slice(0, limit).map(entity => this.mapToTransaction(entity));
    const last = items[items.length - 1];
    const next = entities.length > limit && last
      ? { date: last.date, createdAt: last.createdAt!, id: last.id! }
      : null;
    return { items, next };
  }

  /** Every record the filters find, all pages, as much as a summary needs (FT-116). */
  async findHistoryAmounts(userId: string, filters: HistoryFilters): Promise<HistoryAmount[]> {
    const builder = await this.historyQuery(userId, filters);
    const rows: Array<{ type: string; currency: string | null; amountMinor: number | string }> = await builder
      .select('transaction.type', 'type')
      .addSelect('transaction.currency', 'currency')
      .addSelect('transaction.amountMinor', 'amountMinor')
      .getRawMany();
    return rows.map(row => ({
      type: row.type === TransactionType.INCOME ? 'income' : 'expense',
      currency: isRecordCurrency(row.currency) ? row.currency : 'UZS',
      amountMinor: Number(row.amountMinor),
    }));
  }

  /** A record by id even if it is deleted — to restore it, or to answer a repeated create (FT-106). */
  async findByIdIncludingDeleted(id: string): Promise<Transaction | null> {
    const entity = await this.query({ includeDeleted: true })
      .andWhere('transaction.id = :id', { id })
      .getOne();
    return entity ? this.mapToTransaction(entity) : null;
  }

  async update(id: string, updates: Partial<Transaction>, options: { keepUpdatedAt?: boolean } = {}): Promise<Transaction> {
    const updateData: QueryDeepPartialEntity<TransactionEntity> = {};

    if (updates.amountMinor !== undefined) updateData.amountMinor = updates.amountMinor;
    else if (updates.amount !== undefined) updateData.amountMinor = toMinor(updates.amount);
    if (updates.type !== undefined) {
      updateData.type = updates.type === 'income' ? TransactionType.INCOME : TransactionType.EXPENSE;
    }
    if (updates.semanticType !== undefined) {
      updateData.semanticType = normalizeSemanticType(updates.semanticType, updates.type ?? 'expense');
    }
    if (updates.needsReview !== undefined) updateData.needsReview = updates.needsReview;
    if (updates.description !== undefined) updateData.description = updates.description;
    // A category arrives resolved to its id (FT-099); a bare name is not written
    if (updates.categoryId !== undefined) updateData.categoryId = updates.categoryId;
    if (updates.accountId !== undefined) updateData.accountId = updates.accountId;
    if (updates.currency !== undefined) updateData.currency = updates.currency;
    if (updates.date !== undefined) updateData.date = updates.date;
    // No merchant is NULL, as on a record written without one (#210)
    if (updates.merchant !== undefined) updateData.merchant = updates.merchant || null;
    if (updates.confidence !== undefined) updateData.confidence = updates.confidence;
    // The search text follows the note and the merchant as written now, a cleared one too (FT-107, #210)
    if (updates.description !== undefined || updates.merchant !== undefined) {
      const current = await this.repository.findOne({ where: { id } });
      updateData.searchText = recordSearchText({
        description: updates.description !== undefined ? updates.description : current?.description,
        merchant: updates.merchant !== undefined ? updates.merchant : current?.merchant,
      });
    }

    if (Object.keys(updateData).length > 0) {
      // The column set to itself: TypeORM then leaves out its own `updatedAt = now` (#681)
      if (options.keepUpdatedAt) updateData.updatedAt = () => '"updatedAt"';
      await this.repository.update(id, updateData);
    }

    const updated = await this.findById(id);
    if (!updated) {
      throw new Error(`Transaction with id ${id} not found after update`);
    }

    return updated;
  }

  async getByUserIdAndDateRange(userId: string, from: string, to: string): Promise<Transaction[]> {
    // By the record's day: records saved before FT-100 may keep a full moment («2026-10-14T05:30:00.000Z»)
    const entities = await this.query()
      .andWhere('transaction.userId = :userId', { userId })
      .andWhere('transaction.isArchived = :isArchived', { isArchived: false })
      .andWhere('substr(transaction.date, 1, 10) >= :from', { from })
      .andWhere('substr(transaction.date, 1, 10) <= :to', { to })
      .orderBy('transaction.date', 'DESC')
      .getMany();

    return entities.map(entity => this.mapToTransaction(entity));
  }

  async findByAccount(userId: string, accountId: string, range: { from?: string; to?: string } = {}): Promise<Transaction[]> {
    // By the record's day, as getByUserIdAndDateRange: older records may keep a full moment in `date`
    const builder = this.query()
      .andWhere('transaction.userId = :userId', { userId })
      .andWhere('transaction.accountId = :accountId', { accountId })
      .andWhere('transaction.isArchived = :isArchived', { isArchived: false });
    if (range.from !== undefined) builder.andWhere('substr(transaction.date, 1, 10) >= :from', { from: range.from });
    if (range.to !== undefined) builder.andWhere('substr(transaction.date, 1, 10) <= :to', { to: range.to });
    const entities = await builder.orderBy('transaction.date', 'DESC').addOrderBy('transaction.createdAt', 'DESC').getMany();
    return entities.map(entity => this.mapToTransaction(entity));
  }

  async findLatestAccountDayBefore(userId: string, accountId: string, day: string): Promise<string | null> {
    const row = await this.repository.createQueryBuilder('transaction')
      .select('MAX(substr(transaction.date, 1, 10))', 'latest')
      .where('transaction.deletedAt IS NULL')
      .andWhere('transaction.userId = :userId', { userId })
      .andWhere('transaction.accountId = :accountId', { accountId })
      .andWhere('transaction.isArchived = :isArchived', { isArchived: false })
      .andWhere('substr(transaction.date, 1, 10) < :day', { day })
      .getRawOne<{ latest: string | null }>();
    return row?.latest ?? null;
  }

  async findFirstRecordDate(userId: string): Promise<string | null> {
    const row = await this.repository.createQueryBuilder('transaction')
      .select('MIN(substr(transaction.date, 1, 10))', 'first')
      .where('transaction.deletedAt IS NULL')
      .andWhere('transaction.userId = :userId', { userId })
      .andWhere('transaction.isArchived = :isArchived', { isArchived: false })
      .getRawOne<{ first: string | null }>();
    return row?.first ?? null;
  }

  async findByUserId(userId: string, limit?: number): Promise<Transaction[]> {
    const queryBuilder = this.query()
      .andWhere('transaction.userId = :userId', { userId })
      .andWhere('transaction.isArchived = :isArchived', { isArchived: false })
      .orderBy('transaction.date', 'DESC')
      .addOrderBy('transaction.createdAt', 'DESC');

    if (limit) {
      queryBuilder.take(limit);
    }

    const entities = await queryBuilder.getMany();
    return entities.map(entity => this.mapToTransaction(entity));
  }

  private mapToTransaction(entity: TransactionEntity): Transaction {
    return transactionFromEntity(entity);
  }

  /** The record as stored, archived or not: what create and restore answer with. */
  private async findByIdIncludingArchived(id: string): Promise<Transaction | null> {
    const entity = await this.query()
      .andWhere('transaction.id = :id', { id })
      .getOne();

    return entity ? this.mapToTransaction(entity) : null;
  }
}

/**
 * A stored row, its category joined, as the domain's record: what every read of the repository answers, and what
 * `GET /api/sync` sends of a record (#480).
 */
export function transactionFromEntity(entity: TransactionEntity): Transaction {
  return {
    id: entity.id,
    amountMinor: Number(entity.amountMinor),
    amount: fromMinor(Number(entity.amountMinor)),
    type: entity.type === TransactionType.INCOME ? 'income' : 'expense',
    semanticType: normalizeSemanticType(entity.semanticType, entity.type === TransactionType.INCOME ? 'income' : 'expense'),
    needsReview: entity.needsReview ?? false,
    description: entity.description,
    date: entity.date,
    userId: entity.userId,
    merchant: entity.merchant ?? undefined,
    confidence: entity.confidence ? Number(entity.confidence) : undefined,
    originalText: entity.originalText,
    originalParsing: entity.originalParsing ? JSON.parse(entity.originalParsing) : undefined,
    categoryId: entity.categoryId,
    category: entity.categoryRef?.name ?? entity.legacyCategory ?? 'Другое',
    categoryColor: entity.categoryRef?.color,
    accountId: entity.accountId,
    currency: isRecordCurrency(entity.currency) ? entity.currency : 'UZS',
    source: isRecordSource(entity.source) ? entity.source : undefined,
    userName: undefined, // We'll get this from User entity later
    isArchived: entity.isArchived ?? false,
    createdAt: entity.createdAt?.toISOString(),
    // Only deleted records and records sent with a client id carry these, so others keep their shape
    ...(entity.deletedAt ? { deletedAt: new Date(entity.deletedAt).toISOString() } : {}),
    ...(entity.clientId ? { clientId: entity.clientId } : {}),
  };
}

/** The name of an error and SQLite's code (`SQLITE_IOERR`), when it has one: what a log line may say of it (#618). */
function readBackCause(error: unknown): { errorName: string; code?: string } {
  const errorName = error instanceof Error ? error.name : typeof error;
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? { errorName, code } : { errorName };
}
