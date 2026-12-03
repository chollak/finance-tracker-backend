import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { ProcessTextInputUseCase } from '../src/modules/voiceProcessing/application/processTextInput';
import { ProcessVoiceInputUseCase } from '../src/modules/voiceProcessing/application/processVoiceInput';
import { AnalysisResult, ParsedTransaction, TranscriptionService } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { CreateTransactionUseCase } from '../src/modules/transaction/application/createTransaction';
import { readWrittenNumber } from '../src/modules/voiceProcessing/domain/writtenNumber';

// ffmpeg is faked: a real one on fake audio is one more process per voice test (#295)
jest.mock('child_process', () => jest.requireActual('./helpers/fakeFfmpeg').childProcessWithFakeFfmpeg());

jest.mock('../src/modules/voiceProcessing/infrastructure/openAITranscriptionService');

/**
 * FT-185: Wallet writes a payment as «28 000,00 UZS» — groups split by a (non-breaking) space, kopecks after a
 * comma, the code after the number. The text fast path took the comma for a thousands separator and wrote
 * 2 800 000 сум. A comma before one or two digits at the end is the decimal one; before three, a thousands group.
 */
const NBSP = '\u00a0';

function aiReading(amount: number, extra: Partial<ParsedTransaction> = {}): AnalysisResult {
  return {
    transactions: [{ intent: 'transaction', amount, category: 'Другое', type: 'expense', date: '2026-10-30', ...extra }],
    debts: [],
  };
}

function makeText(ai: AnalysisResult | Error = { transactions: [], debts: [] }) {
  const analyzeInput = ai instanceof Error ? jest.fn().mockRejectedValue(ai) : jest.fn().mockResolvedValue(ai);
  const openAIService = { analyzeInput, analyzeTransactions: jest.fn(), transcribe: jest.fn() } as unknown as TranscriptionService;
  const createTransactionUseCase = {
    execute: jest.fn().mockResolvedValue({ success: true, data: 'record-1' }),
  } as unknown as CreateTransactionUseCase;
  return {
    analyzeInput,
    create: createTransactionUseCase.execute as jest.Mock,
    useCase: new ProcessTextInputUseCase(openAIService, createTransactionUseCase),
  };
}

function written(create: jest.Mock): { amount: number; currency: string; needsReview: boolean } {
  expect(create).toHaveBeenCalledTimes(1);
  return create.mock.calls[0][0];
}

describe('a decimal comma in a phrase (FT-185)', () => {
  it.each([
    [`28${NBSP}000,00`, 28_000],
    ['28 000,00', 28_000],
    ['28000,00', 28_000],
    ['1 234,50', 1_234.5],
    ['4,5', 4.5],
    ['150,000', 150_000],
    ['1,234,567', 1_234_567],
    ['28,000.50', 28_000.5],
    ['4.50', 4.5],
    ['25 000', 25_000],
    ['500', 500],
  ])('reads «%s» as %d', (token, value) => {
    expect(readWrittenNumber(token)).toBe(value);
  });

  // FT-206: a point before exactly three digits groups thousands, so these are numbers now
  it.each([
    ['1.234.567', 1_234_567],
    ['1.234,50', 1_234.5],
  ])('reads «%s» as %d (FT-206)', (token, value) => {
    expect(readWrittenNumber(token)).toBe(value);
  });

  it('reads no number from «1.234.5»', () => {
    expect(readWrittenNumber('1.234.5')).toBeNull();
  });

  describe('on the text fast path', () => {
    it.each([
      [`Ooo Mazzali Super Food 28${NBSP}000,00${NBSP}UZS`, 28_000, 'UZS'],
      ['Ooo Mazzali Super Food 28 000,00 UZS', 28_000, 'UZS'],
      ['кофе 28 000,00', 28_000, 'UZS'],
      ['кофе 28000,00', 28_000, 'UZS'],
      // Сумы are whole: tiyin round to the nearest сум (Shukur, 2026-10-30)
      ['кофе 1 234,50 сум', 1_235, 'UZS'],
      ['кофе 4,50 $', 4.5, 'USD'],
      ['кофе 25 000', 25_000, 'UZS'],
      ['кофе 25000', 25_000, 'UZS'],
      // Three digits after a comma are a thousands group, as before
      ['кофе 150,000', 150_000, 'UZS'],
      ['зарплата 28 000,00', 28_000, 'UZS'],
    ])('«%s» is %d %s without asking the AI', async (phrase, amount, currency) => {
      const { analyzeInput, create, useCase } = makeText();

      await useCase.execute(phrase, 'user1', { source: 'miniapp' });

      expect(analyzeInput).not.toHaveBeenCalled();
      expect(written(create)).toEqual(expect.objectContaining({ amount, currency }));
    });

    it.each([
      ['кофе 25к', 25_000],
      ['кофе 500', 500_000],
      ['такси 1.5к', 1_500],
    ])('«%s» is still %d', async (phrase, amount) => {
      const { analyzeInput, create, useCase } = makeText();

      await useCase.execute(phrase, 'user1', { source: 'miniapp' });

      expect(analyzeInput).not.toHaveBeenCalled();
      expect(written(create)).toEqual(expect.objectContaining({ amount }));
    });

    it('says nothing about thousands for an amount written in full', async () => {
      const { useCase } = makeText();

      const result = await useCase.execute('кофе 150,000', 'user1', { source: 'miniapp' });

      expect(result.transactions[0].assumptions).not.toContainEqual(expect.objectContaining({ kind: 'thousands' }));
    });
  });

  describe('fractions of сум (Shukur, 2026-10-30)', () => {
    it.each([
      ['кофе 1,5', 1_500, '1,5'],
      ['обед 12,50', 12_500, '12,50'],
      ['кофе 0,5', 500, '0,5'],
      // 1.1 × 1000 is 1100.0000000000002 in floating point
      ['кофе 1,1', 1_100, '1,1'],
    ])('a bare «%s» on an expense is %d сум, and the answer says so', async (phrase, amount, writtenAs) => {
      const { create, useCase } = makeText();

      const result = await useCase.execute(phrase, 'user1', { source: 'miniapp' });

      expect(written(create)).toEqual(expect.objectContaining({ amount, currency: 'UZS' }));
      expect(result.transactions[0].assumptions).toContainEqual({ kind: 'thousands', written: writtenAs, amount });
    });

    it.each([
      ['кофе 28 000,00', 28_000, 'UZS'],
      ['кофе 1 234,49 сум', 1_234, 'UZS'],
      ['кофе 4,50 $', 4.5, 'USD'],
    ])('«%s» is %d %s, with nothing said about thousands', async (phrase, amount, currency) => {
      const { create, useCase } = makeText();

      const result = await useCase.execute(phrase, 'user1', { source: 'miniapp' });

      expect(written(create)).toEqual(expect.objectContaining({ amount, currency }));
      expect(result.transactions[0].assumptions).not.toContainEqual(expect.objectContaining({ kind: 'thousands' }));
    });

    it('rounds the AI\'s tiyin to whole сум', async () => {
      const { create, useCase } = makeText(aiReading(1_234.5));

      await useCase.execute('Mazzali 1 234,50 сум', 'user1', { source: 'miniapp' });

      expect(written(create)).toEqual(expect.objectContaining({ amount: 1_235, currency: 'UZS' }));
    });

    it('reads an income as written, in whole сум: cashback is not thousands', async () => {
      const { create, useCase } = makeText(aiReading(870.4, { type: 'income', semanticType: 'income' }));

      const result = await useCase.execute('Mazzali кэшбэк 870,40', 'user1', { source: 'miniapp' });

      expect(written(create)).toEqual(expect.objectContaining({ amount: 870, currency: 'UZS', type: 'income' }));
      expect(result.transactions[0].assumptions).not.toContainEqual(expect.objectContaining({ kind: 'thousands' }));
    });
  });

  describe('when the AI reads the phrase', () => {
    it('keeps a simple phrase\'s own reading right when the AI fails', async () => {
      const { analyzeInput, create, useCase } = makeText(new Error('OpenAI is down'));

      await useCase.execute('Mazzali 28 000,00 UZS', 'user1', { source: 'miniapp' });

      expect(analyzeInput).toHaveBeenCalledTimes(1);
      expect(written(create)).toEqual(expect.objectContaining({ amount: 28_000 }));
    });

    it('pulls a misread trailing number back onto the marked decimal amount', async () => {
      const { create, useCase } = makeText(aiReading(1_788_405_366));

      await useCase.execute('Mazzali 28 000,00 UZS 1788405366', 'user1', { source: 'miniapp' });

      expect(written(create)).toEqual(expect.objectContaining({ amount: 28_000, needsReview: true }));
    });

    it('leaves «4.50 USD» to the AI, which reads 4.5 dollars', async () => {
      const { analyzeInput, create, useCase } = makeText(aiReading(4.5, { currency: 'USD' }));

      await useCase.execute('кофе 4.50 USD', 'user1', { source: 'miniapp' });

      expect(analyzeInput).toHaveBeenCalledTimes(1);
      expect(written(create)).toEqual(expect.objectContaining({ amount: 4.5, currency: 'USD' }));
    });

    it('leaves «3,2 млн» to the AI, which reads 3 200 000', async () => {
      const { analyzeInput, create, useCase } = makeText(aiReading(3_200_000));

      await useCase.execute('такси 3,2 млн', 'user1', { source: 'miniapp' });

      expect(analyzeInput).toHaveBeenCalledTimes(1);
      expect(written(create)).toEqual(expect.objectContaining({ amount: 3_200_000 }));
    });
  });

  describe('in a voice message', () => {
    /** In a folder of this run: a fixed path in /tmp was shared by parallel Jest runs, which took each other's file (#250). */
    let dir: string;
    let filePath: string;

    beforeAll(async () => {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ft185-voice-'));
      filePath = path.join(dir, 'input.ogg');
    });

    afterAll(async () => {
      await fs.rm(dir, { recursive: true, force: true });
    });

    beforeEach(async () => {
      await fs.writeFile(filePath, 'fake audio content');
    });

    afterEach(async () => {
      await fs.unlink(filePath).catch(() => {});
      await fs.unlink(filePath + '.mp3').catch(() => {});
    });

    it.each([
      ['кофе 28 000,00 сум', aiReading(28_000), 28_000, 'UZS'],
      ['кофе 4,50 доллара', aiReading(4.5, { currency: 'USD' }), 4.5, 'USD'],
      ['кофе 12,50', aiReading(12.5), 12_500, 'UZS'],
      ['кофе 1 234,50 сум', aiReading(1_234.5), 1_235, 'UZS'],
    ])('«%s» is written from what the AI read, сум whole', async (heard, ai, amount, currency) => {
      const openAIService = {
        transcribe: jest.fn().mockResolvedValue(heard),
        analyzeInput: jest.fn().mockResolvedValue(ai),
        analyzeTransactions: jest.fn(),
      } as unknown as TranscriptionService;
      const createTransactionUseCase = {
        execute: jest.fn().mockResolvedValue({ success: true, data: 'voice-1' }),
      } as unknown as CreateTransactionUseCase;

      await new ProcessVoiceInputUseCase(openAIService, createTransactionUseCase).execute({ filePath, userId: 'user1', source: 'telegram' });

      expect(written(createTransactionUseCase.execute as jest.Mock)).toEqual(expect.objectContaining({ amount, currency }));
    });
  });
});
