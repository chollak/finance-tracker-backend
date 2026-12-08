import fs from 'fs';
import { DataSource, type Logger as TypeOrmLogger } from 'typeorm';
import { OPEN_READONLY } from 'sqlite3';
import path from 'path';
import { AppConfig } from '../config/appConfig';
import { Transaction, Budget, Debt, DebtPayment, User, Subscription, UsageLimit, UserSettings, Category, Account, FxRate, AccountMove, BotMessage, HandledMessage, NotificationLog, LoginToken, Audit, Goal, AppSignature, SyncTombstone, StatementImport, CaptureLeftover, MerchantRule, SavingsGoal } from './entities';
import { MIGRATIONS } from './migrations';
import { findSchemaDrift, runMigrationsWithBackup } from './migrationRunner';
import { findMissingSyncTriggers } from './syncTriggers';
import { createLogger, LogCategory } from '../logging';

const logger = createLogger(LogCategory.DATABASE);

export const DATABASE_FILE = path.join(process.cwd(), 'data', 'database.sqlite');
export const DATABASE_BACKUP_DIR = path.join(process.cwd(), 'data', 'backups');

export const DATABASE_ENTITIES = [
  Transaction, Budget, Debt, DebtPayment, User, Subscription, UsageLimit, UserSettings, Category, Account, FxRate, AccountMove, BotMessage, HandledMessage, NotificationLog, LoginToken, Audit, Goal, AppSignature, SyncTombstone, StatementImport, CaptureLeftover, MerchantRule, SavingsGoal,
];

/** A literal of SQL: a string in single quotes ('' inside it is a quote; cut short, up to the end) or a number. */
const SQL_STRING_LITERAL = /'(?:[^']|'')*(?:'|$)/g;
const SQL_NUMBER_LITERAL = /(?<![\w.$])(?:0x[0-9a-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)(?![\w.$])/gi;

/**
 * SQL, or SQLite's error about it, with every literal as `?`. TypeORM sends a string as a parameter but writes a number
 * — a record's amount — straight into the text of the query for SQLite (`AbstractSqliteDriver.escapeQueryWithParameters`),
 * and SQLite's error quotes a piece of the text («near "5123400"»). Names of tables and columns stay: they say what
 * failed, and in the SQL TypeORM writes they are the only words that are not keywords.
 */
function withoutSqlValues(text: string): string {
  return text.replace(SQL_STRING_LITERAL, '?').replace(SQL_NUMBER_LITERAL, '?');
}

/**
 * TypeORM's own lines go through the app's logger (#295). Its console logger wrote them with console.log: plain text
 * among the JSON lines of production, and noise in Jest, where the app's logger is silent. Written as before: a failed
 * query and a failed migration (TypeORM calls `logMigration` only then), and its warnings in development. A failed
 * query goes without any value of a record (review of PR #392): not its parameters, not the literals of its text
 * (`withoutSqlValues`), and not the error's stack — sqlite3's verbose mode, which TypeORM turns on, writes the
 * parameters into it.
 */
function appTypeOrmLogger(withWarnings: boolean): TypeOrmLogger {
  const nothing = () => undefined;
  return {
    logQuery: nothing,
    logQueryError: (error, query) =>
      logger.error('Query failed', null, {
        query: withoutSqlValues(query),
        error: withoutSqlValues(typeof error === 'string' ? error : error.message),
      }),
    logQuerySlow: (time, query) => logger.warn('Query is slow', { query: withoutSqlValues(query), timeMs: time }),
    logSchemaBuild: nothing,
    logMigration: (message) => logger.error(message),
    log: (level, message) => {
      if (level === 'warn' && withWarnings) logger.warn(String(message));
    },
  };
}

/**
 * How long a statement waits for a database another process holds (`PRAGMA busy_timeout`, #299) — a backup, a report,
 * a shell — before it fails with `SQLITE_BUSY`, for a write and for the taking back of a phrase's records alike. Set
 * here, not left to the one second the `sqlite3` package waits by itself, which nothing in the project said or tested.
 * Three seconds: such locks last milliseconds, and the worst case of a capture —
 * a write that waits and fails, then three passes of taking back that wait each — stays near 13 s, well inside what
 * the clients wait for an answer (the Mini App 45 s, the iOS app 60 s) and the bot's limit for one update (10 min).
 */
export const DATABASE_BUSY_TIMEOUT_MS = 3000;

/**
 * The journal of the database file (#827): WAL. A reader — `GET /api/sync`'s connection, a backup, a report — no longer
 * waits for a write, nor a write for a reader; only writers wait for each other (`busy_timeout`). The mode is kept in
 * the file: once one connection sets it, every later one — `sqlite3` in the scripts too — opens the file in it. Next to
 * the file live `-wal` and `-shm` while it is open: a copy is taken by `.backup` (backup-db.sh, kapelka-ops.sh) or after
 * a checkpoint (migrationRunner.ts), never by copying the file alone.
 */
export const DATABASE_JOURNAL = { enableWAL: true } as const;

/**
 * What every write of the app's connection skips under WAL (#827): `synchronous = NORMAL` syncs the disk at each
 * checkpoint, not at each commit. The database never breaks; a power cut can lose the last commits before it — the
 * same moments a phone would send again. Kept per connection, so set after it opens.
 */
export async function tuneAppConnection(dataSource: DataSource): Promise<void> {
  await dataSource.query('PRAGMA synchronous = NORMAL');
}

/**
 * One database path: TypeORM over SQLite, schema changed only by migrations (decision Д6, FT-090).
 * `synchronize` is off — it cannot convert types or move data and could drop a column silently.
 */
export function createAppDataSource(databaseFile: string = DATABASE_FILE): DataSource {
  return new DataSource({
    type: 'sqlite',
    database: databaseFile,
    busyTimeout: DATABASE_BUSY_TIMEOUT_MS,
    ...DATABASE_JOURNAL,
    entities: DATABASE_ENTITIES,
    migrations: MIGRATIONS,
    migrationsTableName: 'migrations',
    synchronize: false,
    logger: appTypeOrmLogger(AppConfig.NODE_ENV === 'development'),
  });
}

export const AppDataSource = createAppDataSource();

/**
 * Opens the app's connection and brings the schema up to date. Then the change-number triggers of the iOS app's copy
 * (#480) must all be there: a table rebuilt by a migration loses its triggers, `findSchemaDrift` does not see them, and
 * without them changes would stop reaching the phone with no error at all — so a missing one stops the start, by name.
 * The arguments are for tests; the app opens `data/database.sqlite`.
 */
export async function initializeDatabase(
  dataSource: DataSource = AppDataSource,
  databaseFile: string = DATABASE_FILE,
  backupDir: string = DATABASE_BACKUP_DIR
): Promise<DataSource> {
  try {
    logger.info('Initializing SQLite database...');
    fs.mkdirSync(path.dirname(databaseFile), { recursive: true });

    if (!dataSource.isInitialized) {
      await dataSource.initialize();
    }
    await tuneAppConnection(dataSource);

    const { applied, backupPath } = await runMigrationsWithBackup(dataSource, databaseFile, backupDir);
    if (applied.length > 0) {
      logger.info('Database migrations applied', { applied, backupPath });
    }

    const drift = await findSchemaDrift(dataSource);
    if (drift.length > 0) {
      logger.warn('Database schema differs from entities — add a migration', { pendingSql: drift });
    }

    const missingTriggers = await findMissingSyncTriggers(dataSource);
    if (missingTriggers.length > 0) {
      throw new Error(
        `Change-number triggers are missing: ${missingTriggers.join(', ')} — a migration that rebuilds a table must create them again (database-guide.md)`
      );
    }

    logger.info('SQLite database connected successfully');
    return dataSource;
  } catch (error) {
    logger.error('Database connection failed', error as Error);
    throw new Error(`Database initialization failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
}

/**
 * The second connection to the same file, only for `GET /api/sync` (#480, ios-offline-sync.md, «Почему номер надёжен»).
 * TypeORM gives SQLite one connection, so a read through the app's could fall inside another request's open write and
 * see a change number that is then rolled back and given again — the phone would miss the next real change with it.
 * This connection sees a write whole after its COMMIT or not at all. `OPEN_READONLY`: it can never write, so whatever
 * would create something missing runs before, through the app's. No migrations, no `synchronize`.
 */
export function createSyncReadDataSource(databaseFile: string = DATABASE_FILE): DataSource {
  return new DataSource({
    type: 'sqlite',
    database: databaseFile,
    flags: OPEN_READONLY,
    busyTimeout: DATABASE_BUSY_TIMEOUT_MS,
    entities: DATABASE_ENTITIES,
    synchronize: false,
    logger: appTypeOrmLogger(AppConfig.NODE_ENV === 'development'),
  });
}

export const SyncReadDataSource = createSyncReadDataSource();

/**
 * Another read-write connection to the same file, for a write that spans tables and must be all in or none — the
 * records, moves and links of a bank statement (#626). The app's connection cannot hold `BEGIN…COMMIT`: it is shared
 * by every request, whose queries would run inside it (FT-106). Writes on this one wait for the app's as another
 * process's would (`busy_timeout`). No migrations, no `synchronize`; its owner opens it when first needed.
 */
export function createWriteDataSource(databaseFile: string = DATABASE_FILE): DataSource {
  return new DataSource({
    type: 'sqlite',
    database: databaseFile,
    busyTimeout: DATABASE_BUSY_TIMEOUT_MS,
    ...DATABASE_JOURNAL,
    entities: DATABASE_ENTITIES,
    synchronize: false,
    logger: appTypeOrmLogger(AppConfig.NODE_ENV === 'development'),
  });
}

/**
 * Opens the app's connection (`initializeDatabase`), then the read-only one of sync: only after it, because a new
 * install has no database file before the migrations make it (`OPEN_READONLY` would fail with `SQLITE_CANTOPEN`), and
 * the change numbers and their triggers must be in place before anyone reads them.
 */
export async function initializeDatabases(
  appDataSource: DataSource = AppDataSource,
  syncReadDataSource: DataSource = SyncReadDataSource,
  databaseFile: string = DATABASE_FILE,
  backupDir: string = DATABASE_BACKUP_DIR
): Promise<void> {
  await initializeDatabase(appDataSource, databaseFile, backupDir);
  if (!syncReadDataSource.isInitialized) await syncReadDataSource.initialize();
}

export async function closeDatabase(): Promise<void> {
  if (SyncReadDataSource.isInitialized) {
    await SyncReadDataSource.destroy();
  }
  if (AppDataSource.isInitialized) {
    // What the query planner learned of the tables this run, for the next one (#827); a failure must not stop the close
    await AppDataSource.query('PRAGMA optimize').catch(() => undefined);
    await AppDataSource.destroy();
    logger.info('SQLite database connection closed');
  }
}
