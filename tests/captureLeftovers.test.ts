import { ProcessTextInputUseCase } from '../src/modules/voiceProcessing/application/processTextInput';
import { ItemWithoutAmount } from '../src/modules/voiceProcessing/domain/processedTransaction';
import { ParsedTransaction, TranscriptionService } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { QuickCaptureService } from '../src/modules/quickCapture/application/quickCaptureService';
import { QuickCaptureModule } from '../src/modules/quickCapture/quickCaptureModule';
import { CaptureLeftovers } from '../src/modules/quickCapture/domain/quickCaptureTypes';
import { SqliteCaptureLeftoversRepository } from '../src/modules/quickCapture/infrastructure/SqliteCaptureLeftoversRepository';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { recordsOn } from './helpers/records';
import { registerLoggerFactory } from '../src/shared/application/logging';
import { createLogger } from '../src/shared/infrastructure/logging';
import { captureLogLines, levelOf } from './helpers/logLines';

/**
 * #440: what a phrase did not write — refused for what it says (#299) and named without an amount (FT-123) — is kept
 * by its `clientId`, so the phrase sent again after a lost answer is answered with the same lines, not only with the
 * records found.
 */

const CLIENT_ID = '4f0c2a8e-1d3b-4c5e-9f6a-7b8c9d0e1f2a';
const coffee: ParsedTransaction = { intent: 'transaction', amount: 25000, category: 'Кафе', type: 'expense', date: '2026-11-18', description: 'кофе' };
const car: ParsedTransaction = { intent: 'transaction', amount: 1_200_000_000, category: 'Транспорт', type: 'expense', date: '2026-11-18', description: 'машина' };
const taxi: ItemWithoutAmount = { description: 'такси', category: 'Транспорт', type: 'expense', date: '2026-11-18' };

describe('a repeat answers what the phrase did not write (#440)', () => {
  let db: TestDatabase;
  let openAI: { analyzeInput: jest.Mock; transcribe: jest.Mock };
  let leftovers: SqliteCaptureLeftoversRepository;
  let service: QuickCaptureService;

  const migrated = prepareDatabaseOnce();

  beforeEach(async () => {
    db = await migrated.open();
    const records = recordsOn(db.dataSource);
    openAI = { analyzeInput: jest.fn(), transcribe: jest.fn() };
    const pipeline = new ProcessTextInputUseCase(openAI as unknown as TranscriptionService, records.create, undefined, records.catalog);
    leftovers = new SqliteCaptureLeftoversRepository(db.dataSource);
    service = new QuickCaptureService(pipeline, records.repository, undefined, undefined, undefined, leftovers);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await db.close();
  });

  const reads = (transactions: ParsedTransaction[], withoutAmount?: ItemWithoutAmount[]) =>
    openAI.analyzeInput.mockResolvedValue({ transactions, debts: [], ...(withoutAmount ? { withoutAmount } : {}) });
  const rows = async (): Promise<number> => (await db.dataSource.query('SELECT COUNT(*) AS n FROM capture_leftovers'))[0].n;
  const request = { text: 'кофе 25к, машина 1.2 млрд, такси', userId: 'user-1', clientId: CLIENT_ID, source: 'ios_shortcut' as const };

  it('a phrase written in part: the repeat names the refused and the named without an amount, as the first answer did', async () => {
    reads([coffee, car], [taxi]);

    const first = await service.capture(request);
    const again = await service.capture(request);

    expect(again.repeated).toBe(true);
    expect(again.transactions.map(record => record.id)).toEqual(first.transactions.map(record => record.id));
    expect(again.notWritten).toEqual([{ description: 'машина', reason: 'amount_too_large' }]);
    expect(again.withoutAmount).toEqual([taxi]);
    expect(again.ack.summary).toBe(first.ack.summary);
    expect(openAI.analyzeInput).toHaveBeenCalledTimes(1);
  });

  it('a phrase that wrote nothing: the repeat answers the same refusal, without reading the phrase again', async () => {
    reads([car]);
    const phrase = { ...request, text: 'купил машину за 1.2 млрд' };

    const first = await service.capture(phrase);
    const again = await service.capture(phrase);

    expect(again).toEqual({ ...first, repeated: true });
    expect(again.status).toBe('no_transaction');
    expect(openAI.analyzeInput).toHaveBeenCalledTimes(1);
  });

  it('a phrase only without an amount: the repeat asks the same', async () => {
    reads([], [taxi]);
    const phrase = { ...request, text: 'такси' };

    await service.capture(phrase);
    const again = await service.capture(phrase);

    expect(again.repeated).toBe(true);
    expect(again.status).toBe('no_transaction');
    expect(again.withoutAmount).toEqual([taxi]);
    expect(again.notWritten).toBeUndefined();
    expect(openAI.analyzeInput).toHaveBeenCalledTimes(1);
  });

  it('keeps nothing for a phrase written whole, or one without a clientId', async () => {
    reads([coffee]);
    await service.capture(request);
    reads([car]);
    await service.capture({ text: 'машина 1.2 млрд', userId: 'user-1' });

    expect(await rows()).toBe(0);
  });

  it('is kept per user: another user’s phrase with the same clientId is read anew', async () => {
    reads([car]);
    await service.capture(request);
    reads([coffee]);

    const other = await service.capture({ ...request, userId: 'user-2' });

    expect(other.repeated).toBeUndefined();
    expect(other.notWritten).toBeUndefined();
    expect(other.transactions.map(record => record.amount)).toEqual([25000]);
  });

  it('a failure to keep them does not fail the phrase: its records are in, the answer is the first one', async () => {
    reads([coffee, car]);
    jest.spyOn(leftovers, 'save').mockRejectedValueOnce(new Error('SQLITE_BUSY: database is locked'));
    registerLoggerFactory(createLogger);
    const log = captureLogLines();
    let lines: string[];
    try {
      const first = await service.capture(request);
      expect(first.repeated).toBeUndefined();
      expect(first.notWritten).toEqual([{ description: 'машина', reason: 'amount_too_large' }]);
      lines = await log.lines();
    } finally {
      log.restore();
    }

    const failed = lines.find(line => line.includes('not kept'));
    expect(failed && levelOf(failed)).toBe('warn');
    // The phrase is user content: neither the names nor the error's text are logged
    expect(lines.join('\n')).not.toMatch(/машина|кофе|SQLITE/);

    const again = await service.capture(request);
    expect(again.repeated).toBe(true);
    expect(again.notWritten).toBeUndefined();
  });

  it('a row that cannot be read is no row: the repeat answers the records alone', async () => {
    reads([coffee, car]);
    await service.capture(request);
    await db.dataSource.query(`UPDATE capture_leftovers SET not_written = 'не json'`);

    const again = await service.capture(request);

    expect(again.repeated).toBe(true);
    expect(again.transactions.map(record => record.amount)).toEqual([25000]);
    expect(again.notWritten).toBeUndefined();
  });
});

describe('leftovers older than 90 days go at the start (#686)', () => {
  let db: TestDatabase;
  const migrated = prepareDatabaseOnce();

  beforeEach(async () => {
    db = await migrated.open();
  });

  afterEach(async () => {
    await db.close();
  });

  it('removes only the rows past 90 days, as the sync tombstones', async () => {
    const leftovers = new SqliteCaptureLeftoversRepository(db.dataSource);
    const kept: CaptureLeftovers = { notWritten: [{ description: 'машина', reason: 'amount_too_large' }], withoutAmount: [] };
    await leftovers.save('user-1', 'old', kept);
    await leftovers.save('user-1', 'edge', kept);
    await leftovers.save('user-1', 'fresh', kept);
    await db.dataSource.query(`UPDATE capture_leftovers SET created_at = '2026-08-01 10:00:00' WHERE client_id = 'old'`);
    await db.dataSource.query(`UPDATE capture_leftovers SET created_at = '2026-09-08 12:00:00' WHERE client_id = 'edge'`);
    await db.dataSource.query(`UPDATE capture_leftovers SET created_at = '2026-12-05 09:00:00' WHERE client_id = 'fresh'`);
    const module = new QuickCaptureModule({} as QuickCaptureService, leftovers);

    // 90 days before 2026-12-07 12:00 UTC is 2026-09-08 12:00: a row of that very second stays
    expect(await module.purgeOldLeftovers(new Date('2026-12-07T12:00:00Z'))).toBe(1);

    const left = await db.dataSource.query(`SELECT client_id FROM capture_leftovers ORDER BY client_id`);
    expect(left.map((row: { client_id: string }) => row.client_id)).toEqual(['edge', 'fresh']);
    expect(await leftovers.find('user-1', 'fresh')).toEqual(kept);
  });

  it('a row written now by SQLite itself stays', async () => {
    const leftovers = new SqliteCaptureLeftoversRepository(db.dataSource);
    await leftovers.save('user-1', 'now', { notWritten: [], withoutAmount: [{ description: 'такси', category: 'Транспорт', type: 'expense' }] });

    expect(await new QuickCaptureModule({} as QuickCaptureService, leftovers).purgeOldLeftovers()).toBe(0);
    expect(await leftovers.purgeOlderThan(new Date(Date.now() + 60_000))).toBe(1);
  });

  it('without a store there is nothing to remove', async () => {
    expect(await new QuickCaptureModule({} as QuickCaptureService).purgeOldLeftovers()).toBe(0);
  });
});
