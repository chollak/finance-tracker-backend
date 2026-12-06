import sqlite3 from 'sqlite3';
import { TASHKENT_OFFSET_HOURS } from './period';
import { EMPTY_COPY_MESSAGE } from './copyCommand';

/**
 * Reads the records of a period from a copy of the database for the capture quality report (FT-217).
 *
 * Read-only by construction: the file is opened `OPEN_READONLY` (never created, never written — the driver refuses),
 * `PRAGMA query_only` is on, and only `PRAGMA table_info` and one `SELECT` are issued. TypeORM is not used: its data
 * source would apply pending migrations.
 *
 * Private by construction: the query compares amounts, categories and texts inside SQLite and returns only days, a
 * source and yes/no facts, and the time of the newest record. No amount, note, merchant, phrase or name ever reaches
 * this process, so none can be printed.
 */

/** One record of the period, as facts only. */
export interface CaptureRow {
  /**
   * The day of the operation, `transactions.date`: the day said in the phrase, the payment's or the phrase's
   * `capturedAt` for iOS and Apple Pay, the message's time for the bot (FT-182), the day picked in the Mini App.
   */
  day: string;
  /** YYYY-MM-DD on the Tashkent calendar of `createdAt`: the day it reached the server. */
  sentDay: string;
  /** Written two days or more before the report's moment: time enough to have been corrected. */
  aged: boolean;
  /** Counted, never printed. */
  userId: string;
  /** `transactions.source` as stored: telegram, miniapp, ios_shortcut, apple_pay, receipt, manual, statement; null for old ones. */
  source: string | null;
  /** A bot message shows it: true when that message was a voice (the bot «heard» it). Null when no message shows it. */
  botVoice: boolean | null;
  /** The bot message still shows «?» at its category: nobody picked or confirmed one (`state.guessed`). */
  botGuessed: boolean;
  /** The last change of its bot message was its account (`state.changed` «Счёт: …»). */
  botLastAccount: boolean;
  /** The last change of its bot message was its date (`state.changed` «Дата: …»). */
  botLastDate: boolean;
  deleted: boolean;
  /**
   * `updatedAt` later than `createdAt`: something in the record changed after it was written. A confirmation — only
   * «Нужно проверить» taken off — keeps `updatedAt` since #681; one made before it moved it too.
   */
  touched: boolean;
  /** `originalParsing` is there: what the parse gave when the record was written. */
  hasParse: boolean;
  categorySnapshot: boolean;
  amountSnapshot: boolean;
  /** The category now is not the one the parse wrote it to (`originalParsing.categoryId`, FT-184). */
  categoryChanged: boolean;
  /** The amount now is not the parse's (`originalParsing.amount`, in major units). */
  amountChanged: boolean;
  /** The type or the semantic type now is not the parse's. */
  typeChanged: boolean;
  /**
   * It was written with «Нужно проверить»: `originalParsing.needsReviewAtWrite` (#681) — the parse, the account, the
   * currency or a large amount put it; on records written before it, the parse's flag or the large amount's.
   */
  flaggedAtWrite: boolean;
  /** It is flagged «Нужно проверить» now. */
  flaggedNow: boolean;
  /** Its currency is not its account's: dollars written to a сум account. */
  currencyMismatch: boolean;
}

export interface CaptureQuery {
  dbPath: string;
  /** The period, by the day of the operation; records sent in it are read too, for the series by the day sent. */
  from: string;
  to: string;
  /** A Telegram id or a user id; all users when absent. */
  user?: string;
  /** The report's moment: what is two days old is counted from it. */
  now: Date;
}

export interface CaptureRead {
  rows: CaptureRow[];
  /** The newest `createdAt` in the whole copy, YYYY-MM-DD HH:MM in Tashkent; null when it has no records. */
  lastRecordAt: string | null;
}

const REQUIRED_COLUMNS: Record<string, readonly string[]> = {
  transactions: [
    'id', 'userId', 'source', 'date', 'createdAt', 'updatedAt', 'deleted_at', 'needsReview', 'originalParsing', 'category_id',
    'account_id', 'amount_minor', 'type', 'semanticType', 'currency',
  ],
  bot_messages: ['record_ids', 'state', 'heard'],
  accounts: ['id', 'currency'],
  users: ['id', 'telegram_id'],
};

const TASHKENT = `'+${TASHKENT_OFFSET_HOURS} hours'`;
const SENT_DAY = (column: string) => `date(${column}, ${TASHKENT})`;
/** Records saved before FT-100 may keep a full moment in `date`: its day is the first ten characters. */
const OPERATION_DAY = (column: string) => `substr(${column}, 1, 10)`;
/** Days a record has had to be corrected before it counts among the older ones. */
const AGED_DAYS = 2;

/** Booleans from SQLite come as 0/1 (or NULL); the parse JSON is read only where it is valid JSON. */
const CAPTURES_SQL = `
WITH
messages AS (
  SELECT record_ids, state, heard FROM bot_messages WHERE json_valid(record_ids) AND json_valid(state)
),
shown AS (
  SELECT r.value AS record_id,
         MAX(m.heard IS NOT NULL AND trim(m.heard) <> '') AS voiced,
         MAX(EXISTS (SELECT 1 FROM json_each(m.state, '$.guessed') g WHERE g.value = r.value)) AS guessed
  FROM messages m, json_each(m.record_ids) r
  GROUP BY r.value
),
last_change AS (
  SELECT json_extract(m.record_ids, '$[' || CAST(COALESCE(json_extract(m.state, '$.selected'), 0) AS INTEGER) || ']') AS record_id,
         MAX(instr(COALESCE(json_extract(m.state, '$.changed'), ''), 'Счёт:') = 1) AS account,
         MAX(instr(COALESCE(json_extract(m.state, '$.changed'), ''), 'Дата:') = 1) AS date
  FROM messages m
  GROUP BY 1
),
records AS (
  SELECT t.*, CASE WHEN json_valid(t.originalParsing) THEN t.originalParsing END AS parse
  FROM transactions t
  WHERE (${OPERATION_DAY('t.date')} BETWEEN $from AND $to OR ${SENT_DAY('t.createdAt')} BETWEEN $from AND $to)
    AND ($user IS NULL OR t.userId = $user OR t.userId IN (SELECT id FROM users WHERE telegram_id = $user))
)
SELECT
  ${OPERATION_DAY('r.date')} AS day,
  ${SENT_DAY('r.createdAt')} AS sentDay,
  COALESCE(julianday($now) - julianday(r.createdAt) >= ${AGED_DAYS}, 0) AS aged,
  r.userId AS userId,
  r.source AS source,
  s.voiced AS botVoice,
  COALESCE(s.guessed, 0) AS botGuessed,
  COALESCE(l.account, 0) AS botLastAccount,
  COALESCE(l.date, 0) AS botLastDate,
  r.deleted_at IS NOT NULL AS deleted,
  COALESCE(julianday(r.updatedAt) > julianday(r.createdAt), 0) AS touched,
  r.parse IS NOT NULL AS hasParse,
  json_extract(r.parse, '$.categoryId') IS NOT NULL AS categorySnapshot,
  COALESCE(json_type(r.parse, '$.amount') IN ('integer', 'real'), 0) AS amountSnapshot,
  COALESCE(json_extract(r.parse, '$.categoryId') <> r.category_id, 0) AS categoryChanged,
  CASE WHEN json_type(r.parse, '$.amount') IN ('integer', 'real')
       THEN abs(round(json_extract(r.parse, '$.amount') * 100) - r.amount_minor) >= 1 ELSE 0 END AS amountChanged,
  COALESCE(json_extract(r.parse, '$.type') <> r.type, 0)
    OR COALESCE(json_extract(r.parse, '$.semanticType') <> r.semanticType, 0) AS typeChanged,
  CASE WHEN json_type(r.parse, '$.needsReviewAtWrite') IN ('true', 'false')
       THEN json_extract(r.parse, '$.needsReviewAtWrite') = 1
       ELSE COALESCE(json_extract(r.parse, '$.needsReview'), 0) = 1 OR COALESCE(json_extract(r.parse, '$.largeAmount'), 0) = 1
  END AS flaggedAtWrite,
  r.needsReview = 1 AS flaggedNow,
  COALESCE(r.currency <> a.currency, 0) AS currencyMismatch
FROM records r
LEFT JOIN shown s ON s.record_id = r.id
LEFT JOIN last_change l ON l.record_id = r.id
LEFT JOIN accounts a ON a.id = r.account_id
`;

type Raw = Record<string, string | number | null>;

function openReadOnly(file: string): Promise<sqlite3.Database> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, sqlite3.OPEN_READONLY, error => (error ? reject(error) : resolve(db)));
  });
}

function all(db: sqlite3.Database, sql: string, params: Record<string, unknown> = {}): Promise<Raw[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error: Error | null, rows: Raw[]) => (error ? reject(error) : resolve(rows)));
  });
}

function close(db: sqlite3.Database): Promise<void> {
  return new Promise(resolve => db.close(() => resolve()));
}

/**
 * The tables and columns the query reads: a database older than them is named, not half read. A file without a single
 * table is an empty copy — a `.backup` that failed — not an old schema.
 */
async function assertSchema(db: sqlite3.Database): Promise<void> {
  const [tables] = await all(db, "SELECT count(*) AS count FROM sqlite_master WHERE type = 'table'");
  if (Number(tables?.count ?? 0) === 0) throw new Error(EMPTY_COPY_MESSAGE);
  const missing: string[] = [];
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    const present = new Set((await all(db, `PRAGMA table_info("${table}")`)).map(column => String(column.name)));
    if (present.size === 0) {
      missing.push(`таблицы ${table}`);
      continue;
    }
    missing.push(...columns.filter(column => !present.has(column)).map(column => `${table}.${column}`));
  }
  if (missing.length > 0) {
    throw new Error(
      `В базе нет ${missing.join(', ')}: она старее схемы, которую читает отчёт. Сними копию с живой базы после ` +
      'обновления (scripts/live-update.sh).'
    );
  }
}

const flag = (value: string | number | null) => Number(value) === 1;

function toRow(raw: Raw): CaptureRow {
  return {
    day: String(raw.day),
    sentDay: String(raw.sentDay),
    aged: flag(raw.aged),
    userId: String(raw.userId),
    source: raw.source === null ? null : String(raw.source),
    botVoice: raw.botVoice === null ? null : flag(raw.botVoice),
    botGuessed: flag(raw.botGuessed),
    botLastAccount: flag(raw.botLastAccount),
    botLastDate: flag(raw.botLastDate),
    deleted: flag(raw.deleted),
    touched: flag(raw.touched),
    hasParse: flag(raw.hasParse),
    categorySnapshot: flag(raw.categorySnapshot),
    amountSnapshot: flag(raw.amountSnapshot),
    categoryChanged: flag(raw.categoryChanged),
    amountChanged: flag(raw.amountChanged),
    typeChanged: flag(raw.typeChanged),
    flaggedAtWrite: flag(raw.flaggedAtWrite),
    flaggedNow: flag(raw.flaggedNow),
    currencyMismatch: flag(raw.currencyMismatch),
  };
}

/** SQLite's own text for a moment, UTC: what `createdAt` is compared with. */
const sqliteMoment = (moment: Date) => moment.toISOString().replace('T', ' ').slice(0, 19);

const LAST_RECORD_SQL = `SELECT strftime('%Y-%m-%d %H:%M', MAX(julianday(createdAt)), ${TASHKENT}) AS lastRecordAt FROM transactions`;

export async function readCaptures(query: CaptureQuery): Promise<CaptureRead> {
  const db = await openReadOnly(query.dbPath);
  try {
    await all(db, 'PRAGMA query_only = ON');
    await assertSchema(db);
    const rows = await all(db, CAPTURES_SQL, {
      $from: query.from,
      $to: query.to,
      $user: query.user ?? null,
      $now: sqliteMoment(query.now),
    });
    const lastRecordAt = (await all(db, LAST_RECORD_SQL))[0]?.lastRecordAt;
    return { rows: rows.map(toRow), lastRecordAt: typeof lastRecordAt === 'string' ? lastRecordAt : null };
  } finally {
    await close(db);
  }
}
