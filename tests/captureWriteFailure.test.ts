import express from 'express';
import http from 'http';
import fs from 'fs/promises';
import { ProcessTextInputUseCase } from '../src/modules/voiceProcessing/application/processTextInput';
import { ProcessVoiceInputUseCase } from '../src/modules/voiceProcessing/application/processVoiceInput';
import { CaptureNotSavedError } from '../src/modules/voiceProcessing/domain/voiceErrors';
import { ParsedTransaction, TranscriptionService } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { QuickCaptureService } from '../src/modules/quickCapture/application/quickCaptureService';
import { createQuickCaptureRouter } from '../src/modules/quickCapture/presentation/controllers/quickCaptureController';
import { fieldsForUpdate } from '../src/modules/transaction/application/fieldsForUpdate';
import { errorHandler } from '../src/delivery/web/express/middleware/errorMiddleware';
import { StorageError } from '../src/shared/domain/errors/AppError';
import { MAX_NOTE_LENGTH } from '../src/shared/application/validation/validators';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import sqlite3 from 'sqlite3';
import { DataSource } from 'typeorm';
import { ValidationError } from '../src/shared/domain/errors/AppError';
import { DATABASE_BUSY_TIMEOUT_MS } from '../src/shared/infrastructure/database/database.config';
import { DatabaseFile, prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { recordsOn } from './helpers/records';
import { listenOnLoopback } from './helpers/testServer';
import { captureLogLines, levelOf } from './helpers/logLines';

// ffmpeg is faked: a real one on fake audio is one more process per voice test (#295)
jest.mock('child_process', () => jest.requireActual('./helpers/fakeFfmpeg').childProcessWithFakeFfmpeg());

/**
 * #299: a record that could not be written is an error the client sends again, not «не нашёл операцию» — and a phrase
 * of several records is written whole or not at all. A record refused for what it says (an amount over the limit) is
 * not a failure: it is named with the reason, the rest of the phrase is written.
 */

const CLIENT_ID = '0b7e1c52-9a3d-4e7f-8c21-5d6f7a8b9c0d';
const taxi: ParsedTransaction = { intent: 'transaction', amount: 18000, category: 'Транспорт', type: 'expense', date: '2026-11-18', description: 'такси' };
const coffee: ParsedTransaction = { intent: 'transaction', amount: 25000, category: 'Кафе', type: 'expense', date: '2026-11-18', description: 'кофе' };
const bread: ParsedTransaction = { intent: 'transaction', amount: 7000, category: 'Продукты', type: 'expense', date: '2026-11-18', description: 'хлеб' };
const car: ParsedTransaction = { intent: 'transaction', amount: 1_200_000_000, category: 'Транспорт', type: 'expense', date: '2026-11-18', description: 'машина' };

describe('a record that could not be written (#299)', () => {
  let db: TestDatabase;
  let records: ReturnType<typeof recordsOn>;
  let openAI: { analyzeInput: jest.Mock; transcribe: jest.Mock };
  let pipeline: ProcessTextInputUseCase;
  let service: QuickCaptureService;
  /** What the free limit was told: «+» a record taken, «-» one given back. */
  let counted: string[];

  const migrated = prepareDatabaseOnce();

  beforeEach(async () => {
    db = await migrated.open();
    counted = [];
    const counter = (direction: string) => ({ execute: async () => { counted.push(direction); } });
    records = recordsOn(db.dataSource, {
      subscriptionModule: { getIncrementUsageUseCase: () => counter('+'), getDecrementUsageUseCase: () => counter('-') } as never,
      userModule: { getGetOrCreateUserUseCase: () => ({ execute: jest.fn().mockResolvedValue({ id: 'uuid-1' }) }) } as never,
    });
    openAI = { analyzeInput: jest.fn(), transcribe: jest.fn() };
    pipeline = new ProcessTextInputUseCase(openAI as unknown as TranscriptionService, records.create, records.catalog);
    service = new QuickCaptureService(pipeline, records.repository);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await db.close();
  });

  const reads = (...transactions: ParsedTransaction[]) => openAI.analyzeInput.mockResolvedValue({ transactions, debts: [] });
  const clientIds = async (): Promise<string[]> =>
    (await db.dataSource.query('SELECT client_id FROM transactions ORDER BY client_id')).map((row: { client_id: string }) => row.client_id);
  /** The database refuses the write of a phrase, once: its records are written by one statement (#608). */
  function failWrite(): void {
    const createMany = records.repository.createMany.bind(records.repository);
    let call = 0;
    jest.spyOn(records.repository, 'createMany').mockImplementation(async transactions => {
      call += 1;
      if (call === 1) throw new Error('SQLITE_BUSY: database is locked');
      return createMany(transactions);
    });
  }
  /** What the free limit is told from now on in this test. */
  function countUsage(): string[] {
    counted.length = 0;
    return counted;
  }

  describe('a phrase of two records whose write fails', () => {
    const request = { text: 'такси 18к и кофе 25к', userId: 'user-1', clientId: CLIENT_ID };

    it('writes nothing and is an error, not «no_transaction»', async () => {
      reads(taxi, coffee);
      failWrite();

      const failed = await service.capture(request).catch(error => error);

      expect(failed).toBeInstanceOf(CaptureNotSavedError);
      expect(failed).toBeInstanceOf(StorageError);
      expect(failed.message).not.toMatch(/SQLITE|locked/);
      expect(await clientIds()).toEqual([]);
    });

    it('sent again with the same clientId writes both, once; a third time is a repeat', async () => {
      reads(taxi, coffee);
      failWrite();
      await expect(service.capture(request)).rejects.toBeInstanceOf(CaptureNotSavedError);

      const again = await service.capture(request);

      expect(again.repeated).toBeUndefined();
      expect(again.status).toBe('saved');
      expect(again.transactions.map(record => record.amount)).toEqual([18000, 25000]);
      expect(await clientIds()).toEqual([CLIENT_ID, `${CLIENT_ID}:1`]);

      const third = await service.capture(request);
      expect(third.repeated).toBe(true);
      expect(third.transactions.map(record => record.id)).toEqual(again.transactions.map(record => record.id));
      expect(await clientIds()).toEqual([CLIENT_ID, `${CLIENT_ID}:1`]);
    });

    it('the free limit counts the records once they are in, and nothing of a phrase that is not (#608)', async () => {
      const counted = countUsage();
      reads(taxi, coffee);
      failWrite();

      await expect(service.capture({ ...request, userId: '131184740' })).rejects.toBeInstanceOf(CaptureNotSavedError);
      expect(counted).toEqual([]);

      await service.capture({ ...request, userId: '131184740' });
      expect(counted).toEqual(['+', '+']);

      // A repeat writes nothing, so it counts nothing
      await service.capture({ ...request, userId: '131184740' });
      expect(counted).toEqual(['+', '+']);
    });

    it('a failure of the category or account lookup is the same error', async () => {
      reads(taxi, coffee);
      const resolve = records.book.resolveForRecord.bind(records.book);
      jest.spyOn(records.book, 'resolveForRecord')
        .mockImplementationOnce(resolve)
        // The message of a SQLite error may quote the statement, so only its name and code go to the log (#618)
      .mockRejectedValueOnce(Object.assign(new Error('SQLITE_IOERR: disk I/O error near "x"'), { code: 'SQLITE_IOERR' }));

      await expect(service.capture(request)).rejects.toBeInstanceOf(CaptureNotSavedError);
      expect(await clientIds()).toEqual([]);
    });
  });

  describe('a phrase is written by one statement (#608)', () => {
    const text = 'такси 18к, кофе 25к и хлеб 7к';
    // A Telegram id: the free limit counts the records of one
    const OWNER = '131184740';
    const counter = async (): Promise<number> => Number((await db.dataSource.query('SELECT seq FROM sync_counter WHERE id = 1'))[0].seq);
    const tombstones = async (): Promise<number> => Number((await db.dataSource.query('SELECT COUNT(*) AS n FROM sync_tombstones'))[0].n);

    /** An earlier phrase: the starter categories and «Карта» are made with it, so their change numbers come before. */
    const earlierPhrase = async () => {
      reads(taxi);
      await pipeline.execute('ехали на такси. Вышло 18к', OWNER, { source: 'miniapp', clientId: 'earlier' });
    };

    it('the database refusing its third record leaves none of the three: no change number, no tombstone, nothing counted', async () => {
      await earlierPhrase();
      // A failure inside the database, on the row itself — as a full disk would fail it
      await db.dataSource.query(`CREATE TRIGGER "fail_bread" BEFORE INSERT ON "transactions" WHEN NEW."description" = 'хлеб'
        BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
      const counted = countUsage();
      reads(taxi, coffee, bread);
      const seqBefore = await counter();

      await expect(pipeline.execute(text, OWNER, { source: 'miniapp', clientId: CLIENT_ID })).rejects.toBeInstanceOf(CaptureNotSavedError);

      expect(await clientIds()).toEqual(['earlier']);
      // Taking the records back one by one left a tombstone of each and moved the counter: the phones were told of
      // records they had never seen
      expect(await counter()).toBe(seqBefore);
      expect(await tombstones()).toBe(0);
      expect(counted).toEqual([]);
    });

    it('its records get change numbers one after another, and the counter moves by their count', async () => {
      await earlierPhrase();
      reads(taxi, coffee, bread);
      const seqBefore = await counter();

      await pipeline.execute(text, OWNER, { source: 'miniapp', clientId: CLIENT_ID });

      const rows: Array<{ client_id: string; sync_seq: number }> = await db.dataSource.query(
        'SELECT client_id, sync_seq FROM transactions WHERE client_id <> ? ORDER BY sync_seq', ['earlier']
      );
      expect(rows.map(row => row.client_id)).toEqual([CLIENT_ID, `${CLIENT_ID}:1`, `${CLIENT_ID}:2`]);
      expect(rows.map(row => Number(row.sync_seq))).toEqual([seqBefore + 1, seqBefore + 2, seqBefore + 3]);
      expect(await counter()).toBe(seqBefore + 3);
    });

    it('two copies of one phrase at once: one writes it, the other answers with those records, counted once', async () => {
      await earlierPhrase();
      const counted = countUsage();
      reads(taxi, coffee, bread);
      const createMany = jest.spyOn(records.repository, 'createMany');

      const [first, second] = await Promise.all([
        pipeline.execute(text, OWNER, { source: 'miniapp', clientId: CLIENT_ID }),
        pipeline.execute(text, OWNER, { source: 'miniapp', clientId: CLIENT_ID }),
      ]);

      // Both found nothing before and tried to write: the unique index let one in
      expect(createMany).toHaveBeenCalledTimes(2);
      expect(second.transactions.map(record => record.id)).toEqual(first.transactions.map(record => record.id));
      expect(await clientIds()).toEqual([CLIENT_ID, `${CLIENT_ID}:1`, `${CLIENT_ID}:2`, 'earlier']);
      expect(counted).toEqual(['+', '+', '+']);
    });

    it('a phrase of three goes to the database as one write', async () => {
      reads(taxi, coffee, bread);
      const createMany = jest.spyOn(records.repository, 'createMany');
      const create = jest.spyOn(records.repository, 'create');

      const result = await pipeline.execute(text, OWNER, { source: 'miniapp', clientId: CLIENT_ID });

      expect(result.transactions.map(record => record.description)).toEqual(['такси', 'кофе', 'хлеб']);
      expect(createMany).toHaveBeenCalledTimes(1);
      expect(createMany.mock.calls[0][0]).toHaveLength(3);
      expect(create).not.toHaveBeenCalled();
    });
  });

  describe('a record found by its clientId is not this call’s to take back', () => {
    const text = 'такси 18к, кофе 25к и хлеб 7к';
    const rows = async (): Promise<string[]> =>
      (await db.dataSource.query('SELECT id, client_id, deleted_at, description, amount_minor FROM transactions ORDER BY client_id'))
        .map((row: Record<string, unknown>) => `${row.id}|${row.client_id}|${row.deleted_at ? 'deleted' : 'live'}|${row.description}|${row.amount_minor}`);

    it.each([['live', false], ['softly deleted', true]])('a %s record of an earlier capture stays, with its id and fields', async (_state, softlyDeleted) => {
      reads(taxi);
      const earlier = await pipeline.execute('ехали на такси. Вышло 18к', 'user-1', { source: 'miniapp', clientId: CLIENT_ID });
      if (softlyDeleted) await records.repository.delete(earlier.transactions[0].id);
      const before = await rows();
      expect(before).toHaveLength(1);

      // «<id>» is found by its clientId (no write), «<id>:1» and «<id>:2» go in one write that fails
      reads(taxi, coffee, bread);
      failWrite();
      await expect(pipeline.execute(text, 'user-1', { source: 'miniapp', clientId: CLIENT_ID })).rejects.toBeInstanceOf(CaptureNotSavedError);

      expect(await rows()).toEqual(before);
    });
  });

  it('a record created alone that could not be read back leaves a line in the log, without what the record says (#441)', async () => {
    reads(coffee);
    await pipeline.execute('обедали с командой. Вышло 25к', 'user-1', { source: 'miniapp' });
    const [{ categoryId, accountId }] = await db.dataSource.query('SELECT category_id AS categoryId, account_id AS accountId FROM transactions');
    jest.spyOn(records.repository as unknown as { findByIdIncludingArchived(id: string): Promise<unknown> }, 'findByIdIncludingArchived')
      // The message of a SQLite error may quote the statement, so only its name and code go to the log (#618)
      .mockRejectedValueOnce(Object.assign(new Error('SQLITE_IOERR: disk I/O error near "x"'), { code: 'SQLITE_IOERR' }));
    const log = captureLogLines();
    try {
      const created = await records.repository.create({
        userId: 'user-1', amount: 25000, type: 'expense', category: 'Кафе', categoryId, accountId, date: '2026-11-18', description: 'кофе',
      });

      const lines = (await log.lines()).filter(line => line.includes('could not be read back'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(created.id);
      expect(levelOf(lines[0])).toBe('warn');
      expect(lines[0]).toContain('SQLITE_IOERR');
      expect(lines[0]).toMatch(/errorName[^,]*Error/);
      expect(lines[0]).not.toContain('disk I/O error');
      expect(lines[0]).not.toMatch(/кофе|обедали|25000|25 000/);
    } finally {
      log.restore();
    }
  });

  it('a single record that fails is the error too — the old answer was an empty list', async () => {
    reads(coffee);
    failWrite();

    await expect(pipeline.execute('обедали с командой. Вышло 25к', 'user-1', { source: 'miniapp' })).rejects.toBeInstanceOf(CaptureNotSavedError);
  });

  it('the answer to «Сколько?» that could not be written is the error, not «nothing written»', async () => {
    failWrite();

    await expect(service.captureWithAmount({
      item: { description: 'такси', category: 'Транспорт', type: 'expense', date: '2026-11-18' },
      answer: { text: '18к', amount: 18000, currency: 'UZS' },
      userId: 'user-1',
      source: 'telegram',
    })).rejects.toBeInstanceOf(CaptureNotSavedError);
  });

  it('a voice message fails the same way', async () => {
    jest.spyOn(fs, 'access').mockResolvedValue(undefined);
    jest.spyOn(fs, 'rename').mockResolvedValue(undefined);
    jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);
    openAI.transcribe.mockResolvedValue('такси восемнадцать тысяч и кофе двадцать пять');
    reads(taxi, coffee);
    failWrite();
    const voice = new ProcessVoiceInputUseCase(openAI as unknown as TranscriptionService, records.create, records.catalog);

    await expect(voice.execute({ filePath: '/nowhere/voice.ogg', userId: 'user-1', source: 'telegram', clientId: CLIENT_ID }))
      .rejects.toBeInstanceOf(CaptureNotSavedError);
    expect(await clientIds()).toEqual([]);
  });

  describe('a record refused for what it says', () => {
    it('is not written and is named with the reason; the rest of the phrase is written', async () => {
      reads(coffee, car);

      const result = await service.capture({ text: 'кофе 25к и машина 1.2 млрд', userId: 'user-1', clientId: CLIENT_ID });

      expect(result.status).toBe('saved');
      expect(result.transactions.map(record => record.amount)).toEqual([25000]);
      expect(result.notWritten).toEqual([{ description: 'машина', reason: 'amount_too_large' }]);
      expect(result.ack.summary).toBe('Кофе · 25 000 сум · Кафе\nМашина — не записал: сумма больше 1 000 000 000');
      expect(await clientIds()).toEqual([CLIENT_ID]);
    });

    it('alone is «no_transaction» that says why, not an error to send again', async () => {
      reads(car);

      const result = await service.capture({ text: 'купил машину за 1.2 млрд', userId: 'user-1', clientId: CLIENT_ID });

      expect(result.status).toBe('no_transaction');
      expect(result.notWritten).toEqual([{ description: 'машина', reason: 'amount_too_large' }]);
      expect(result.ack).toEqual({ title: 'Не записал', summary: 'Машина — сумма больше 1 000 000 000', actions: [] });
      expect(await clientIds()).toEqual([]);
    });

    it('an amount that is not above zero has its own reason', async () => {
      reads({ ...coffee, amount: 0 });

      const result = await pipeline.execute('пили кофе, вышло бесплатно', 'user-1', { source: 'miniapp' });

      expect(result.transactions).toEqual([]);
      expect(result.notWritten).toEqual([{ description: 'кофе', reason: 'amount_invalid' }]);
    });

    it('no visible account in the record’s currency is named as that, with the currency', async () => {
      reads(taxi);
      await pipeline.execute('ехали на такси. Вышло 18к', 'user-1', { source: 'miniapp' });
      await db.dataSource.query("UPDATE accounts SET is_hidden = 1 WHERE user_id = 'user-1'");
      reads(coffee);

      const result = await service.capture({ text: 'обедали с командой. Вышло 25к', userId: 'user-1' });

      expect(result.status).toBe('no_transaction');
      expect(result.notWritten).toEqual([{ description: 'кофе', reason: 'no_account', currency: 'UZS' }]);
      expect(result.ack).toEqual({ title: 'Не записал', summary: 'Кофе — нет счёта в сумах', actions: [] });
    });

    it('the answer to «Сколько?» refused for what it says comes back with the reason', async () => {
      jest.spyOn(records.create, 'prepare').mockResolvedValueOnce({ success: false, error: new ValidationError('No visible account to record into', 'accountId') });

      const result = await service.captureWithAmount({
        item: { description: 'такси', category: 'Транспорт', type: 'expense', date: '2026-11-18' },
        answer: { text: '18к', amount: 18000, currency: 'UZS' },
        userId: 'user-1',
      });

      expect(result.transactions).toEqual([]);
      expect(result.notWritten).toEqual([{ description: 'такси', reason: 'no_account', currency: 'UZS' }]);
    });

    it('does not keep the rest of the phrase out, before it or after it', async () => {
      reads(taxi, car, coffee);

      const result = await pipeline.execute('такси 18к, машина 1.2 млрд и кофе 25к', 'user-1', { source: 'miniapp', clientId: CLIENT_ID });

      expect(result.transactions.map(record => record.amount)).toEqual([18000, 25000]);
      // The refused item keeps its place in the phrase: a repeat names the same records
      expect(await clientIds()).toEqual([CLIENT_ID, `${CLIENT_ID}:2`]);
    });
  });

  describe('a note longer than a record takes', () => {
    it('is cut to the limit an edit has, so the record can be edited', async () => {
      const phrase = `вчера обедали с командой. ${'очень '.repeat(120)}вкусно, вышло 45000`;
      reads({ ...coffee, amount: 45000, description: '' });

      const result = await pipeline.execute(phrase, 'user-1', { source: 'miniapp' });

      expect(phrase.length).toBeGreaterThan(MAX_NOTE_LENGTH);
      const [{ description }] = await db.dataSource.query('SELECT description FROM transactions');
      expect(description).toBe(phrase.substring(0, MAX_NOTE_LENGTH));
      expect(result.transactions[0].description).toBe(description);
      expect(fieldsForUpdate({ description }).success).toBe(true);
      expect(fieldsForUpdate({ description: `${description}!` }).success).toBe(false);
    });

    it('the AI’s own long note is cut the same way', async () => {
      reads({ ...coffee, description: 'к'.repeat(MAX_NOTE_LENGTH + 40) });

      await pipeline.execute('обедали с командой. Вышло 25к', 'user-1', { source: 'miniapp' });

      const [{ description }] = await db.dataSource.query('SELECT description FROM transactions');
      expect(description).toHaveLength(MAX_NOTE_LENGTH);
    });
  });

  describe('POST /api/quick-capture', () => {
    let server: http.Server;
    let baseUrl: string;

    beforeEach(async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/quick-capture', createQuickCaptureRouter(service, new UserModule(new SqliteUserRepository(db.dataSource))));
      app.use(errorHandler);
      ({ server, baseUrl } = await listenOnLoopback(app));
    });

    afterEach(done => {
      server.close(done);
    });

    // Signed in as Telegram user 131184740 through the local dev header
    const post = async (body: unknown) => {
      const res = await fetch(`${baseUrl}/api/quick-capture`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dev-User-Id': '131184740' }, body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    const body = { text: 'такси 18к и кофе 25к', userId: '131184740', source: 'ios_shortcut', clientId: CLIENT_ID };

    it('answers 500 INTERNAL_ERROR without the cause; the same clientId sent again answers 200 with both records', async () => {
      reads(taxi, coffee);
      failWrite();

      const failed = await post(body);

      expect(failed.status).toBe(500);
      expect(failed.body).toEqual({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'The capture was not saved, send it again', timestamp: expect.any(String) },
      });

      const again = await post(body);

      expect(again.status).toBe(200);
      expect(again.body.data).toMatchObject({ status: 'saved', transactions: [{ amount: 18000 }, { amount: 25000 }] });
      expect(again.body.data.repeated).toBeUndefined();
      expect(await clientIds()).toEqual([CLIENT_ID, `${CLIENT_ID}:1`]);
    });

    it('answers 200 for a record refused for what it says: nothing to send again', async () => {
      reads(car);

      const refused = await post({ ...body, text: 'купил машину за 1.2 млрд' });

      expect(refused.status).toBe(200);
      expect(refused.body.data).toMatchObject({
        status: 'no_transaction',
        transactions: [],
        notWritten: [{ description: 'машина', reason: 'amount_too_large' }],
        ack: { title: 'Не записал' },
      });
    });
  });
});

/**
 * The same with a real lock (#299, #608): another connection holds the database's write lock, as a backup or a shell
 * would. The connection waits for it (`busy_timeout`); a lock it cannot wait out fails the phrase's one write, so
 * nothing of the phrase is in and the error says so.
 */
describe('a database another connection holds (#299)', () => {
  const text = 'такси 18к, кофе 25к и хлеб 7к';
  let file: DatabaseFile;
  let dataSource: DataSource;
  let records: ReturnType<typeof recordsOn>;
  let service: QuickCaptureService;
  let other: sqlite3.Database;

  const run = (sql: string) => new Promise<void>((resolve, reject) => other.run(sql, error => (error ? reject(error) : resolve())));
  const clientIds = async (): Promise<string[]> =>
    (await dataSource.query('SELECT client_id FROM transactions ORDER BY client_id')).map((row: { client_id: string }) => row.client_id);
  const request = { text, userId: 'user-1', clientId: CLIENT_ID };

  /**
   * The other connection takes the write lock once the phrase is read and its records are ready to go in, and lets it
   * go `heldMs` later.
   */
  function lockBeforeTheWrite(heldMs?: number): void {
    const createMany = records.repository.createMany.bind(records.repository);
    let call = 0;
    jest.spyOn(records.repository, 'createMany').mockImplementation(async transactions => {
      call += 1;
      if (call === 1) {
        await run('BEGIN IMMEDIATE');
        if (heldMs !== undefined) setTimeout(() => { void run('ROLLBACK'); }, heldMs);
      }
      return createMany(transactions);
    });
  }

  const migrated = prepareDatabaseOnce();

  beforeEach(async () => {
    file = migrated.newFile();
    dataSource = await file.open();
    records = recordsOn(dataSource);
    const openAI = { analyzeInput: jest.fn().mockResolvedValue({ transactions: [taxi, coffee, bread], debts: [] }), transcribe: jest.fn() };
    const pipeline = new ProcessTextInputUseCase(openAI as unknown as TranscriptionService, records.create, records.catalog);
    service = new QuickCaptureService(pipeline, records.repository);
    other = new sqlite3.Database(file.file);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await new Promise<void>(resolve => other.close(() => resolve()));
    await file.remove();
  });

  it('the app’s connection waits for a busy database instead of failing at once', async () => {
    expect(await dataSource.query('PRAGMA busy_timeout')).toEqual([{ timeout: DATABASE_BUSY_TIMEOUT_MS }]);
    expect(DATABASE_BUSY_TIMEOUT_MS).toBeGreaterThanOrEqual(1000);
  });

  it('a lock of a second and a half is waited out: the phrase is written whole', async () => {
    // Longer than the second the sqlite3 package waits by itself, shorter than DATABASE_BUSY_TIMEOUT_MS
    lockBeforeTheWrite(1500);

    const result = await service.capture(request);

    expect(result.status).toBe('saved');
    expect(result.transactions.map(record => record.amount)).toEqual([18000, 25000, 7000]);
    expect(result.notWritten).toBeUndefined();
    expect(await clientIds()).toEqual([CLIENT_ID, `${CLIENT_ID}:1`, `${CLIENT_ID}:2`]);
  });

  describe('a lock longer than the connection waits', () => {
    // The app waits 3 s; 50 ms here, so the tests do not
    beforeEach(async () => {
      await dataSource.query('PRAGMA busy_timeout = 50');
    });

    it('nothing of the phrase is in, the error says so; sent again once the lock is gone, it is written once', async () => {
      lockBeforeTheWrite();

      await expect(service.capture(request)).rejects.toBeInstanceOf(CaptureNotSavedError);
      expect(await clientIds()).toEqual([]);

      await run('ROLLBACK');
      jest.restoreAllMocks();
      const again = await service.capture(request);
      expect(again.repeated).toBeUndefined();
      expect(again.notWritten).toBeUndefined();
      expect(await clientIds()).toEqual([CLIENT_ID, `${CLIENT_ID}:1`, `${CLIENT_ID}:2`]);
    });

    it('held from before the phrase: nothing was written, so it is the plain error', async () => {
      await run('BEGIN IMMEDIATE');

      await expect(service.capture(request)).rejects.toBeInstanceOf(CaptureNotSavedError);

      await run('ROLLBACK');
      expect(await clientIds()).toEqual([]);
    });
  });
});
