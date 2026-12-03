import { OpenAITranscriptionService } from '../src/modules/voiceProcessing/infrastructure/openAITranscriptionService';
import { ParsedRecordWriter } from '../src/modules/voiceProcessing/application/writeParsedRecords';
import { ProcessTextInputUseCase } from '../src/modules/voiceProcessing/application/processTextInput';
import { ProcessVoiceInputUseCase } from '../src/modules/voiceProcessing/application/processVoiceInput';
import { AnalysisResult, ParsedTransaction, TranscriptionService } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { ItemWithoutAmount } from '../src/modules/voiceProcessing/domain/processedTransaction';
import { CreateTransactionUseCase } from '../src/modules/transaction/application/createTransaction';
import fs from 'fs/promises';
import { OPENAI_PROMPTS } from '../src/shared/domain/constants/messages';

// ffmpeg is faked: a real one on fake audio is one more process per voice test (#295)
jest.mock('child_process', () => jest.requireActual('./helpers/fakeFfmpeg').childProcessWithFakeFfmpeg());

/**
 * #300: the AI's answer is checked before anything is written. An amount sent as a string is read as the phrase
 * writes numbers, a negative one is its modulus to check, and a date that is no real day up to the day of input is
 * that day, to check.
 */

const TODAY = '2026-11-04';

type ParseResponse = (content: string, today?: string) => AnalysisResult;
const parse: ParseResponse = (content, today = TODAY) =>
  (new OpenAITranscriptionService('test-api-key') as unknown as { parseAnalysisResponse: ParseResponse })
    .parseAnalysisResponse(content, today);

const answer = (items: unknown[]) => JSON.stringify({ items });

function creator() {
  const execute = jest.fn(async (_transaction: any, options: any) => {
    options?.onResolved?.({ category: { id: 'cat-1', name: 'Кафе', presetKey: 'cafe', type: 'expense', isOther: false } });
    return { success: true, data: 'tx-1' };
  });
  return { useCase: { execute } as unknown as CreateTransactionUseCase, execute };
}

const coffee = (changes: Partial<ParsedTransaction> = {}): ParsedTransaction => ({
  intent: 'transaction', amount: 25000, category: 'Кафе', type: 'expense', date: TODAY, description: 'кофе', ...changes,
});

async function write(parsed: Partial<AnalysisResult>, text = 'кофе 25000') {
  const { useCase, execute } = creator();
  const result = await new ParsedRecordWriter(useCase).writeParsed(
    { transactions: [], debts: [], ...parsed },
    { text, input: 'text', source: 'miniapp', userId: 'user-1', fastPath: false, learned: new Map(), today: TODAY }
  );
  return { result, written: execute.mock.calls.map(call => call[0]) };
}

describe('an amount the AI sends as a string is read as the phrase writes it', () => {
  it.each([
    ['25 000', 25000],
    ['150,000', 150000],
    ['4.50', 4.5],
    ['25.000', 25000],
    ['28 000,00', 28000],
  ])('«%s» is %d', (amount, expected) => {
    const result = parse(answer([{ intent: 'transaction', amount, category: 'Кафе', type: 'expense' }]));

    expect(result.transactions.map(t => t.amount)).toEqual([expected]);
  });

  it('writes «кофе 25 000» as 25 000, not 25', async () => {
    const parsed = parse(answer([{ intent: 'transaction', amount: '25 000', category: 'Кафе', type: 'expense' }]));

    const { written } = await write(parsed, 'кофе 25 000');

    expect(written[0].amount).toBe(25000);
  });

  it('keeps a string that names no number an item without an amount', () => {
    const result = parse(answer([{ intent: 'transaction', amount: 'сколько-то', category: 'Транспорт', type: 'expense', description: 'такси' }]));

    expect(result.transactions).toEqual([]);
    expect(result.withoutAmount?.map(item => item.description)).toEqual(['такси']);
  });
});

describe('a negative amount is not lost', () => {
  it('the parser keeps it as a record', () => {
    const result = parse(answer([
      { intent: 'transaction', amount: -25000, category: 'Кафе', type: 'expense', description: 'кофе' },
      { intent: 'transaction', amount: 18000, category: 'Транспорт', type: 'expense', description: 'такси' },
    ]));

    expect(result.transactions.map(t => t.amount)).toEqual([-25000, 18000]);
    expect(result.withoutAmount).toBeUndefined();
  });

  it.each(['expense', 'income'] as const)('an %s is written by its modulus, to check', async type => {
    const { result, written } = await write({
      transactions: [coffee({ amount: -25000, type }), coffee({ amount: 18000, description: 'такси' })],
    }, 'кофе 25000 и такси 18000');

    expect(written.map(t => [t.amount, t.needsReview])).toEqual([[25000, true], [18000, false]]);
    expect(result.transactions[0].needsReview).toBe(true);
  });
});

describe('the date of a record is a real day, not after the day of input', () => {
  it.each([
    ['04.11.2026', 'another format'],
    ['2026-11-31', 'no such day'],
    ['2026-11-25', 'in the future'],
    ['вчера', 'no date at all'],
  ])('«%s» (%s) is the day of input, to check', async date => {
    const { written } = await write({ transactions: [coffee({ date })] });

    expect(written[0].date).toBe(TODAY);
    expect(written[0].needsReview).toBe(true);
  });

  it('an ISO time is the day it writes, nothing to check', async () => {
    const { written } = await write({ transactions: [coffee({ date: '2026-11-03T22:30:00.000Z' })] });

    expect(written[0].date).toBe('2026-11-03');
    expect(written[0].needsReview).toBe(false);
  });

  it('an ISO time in the future is the day of input, to check', async () => {
    const { written } = await write({ transactions: [coffee({ date: '2026-11-05T00:00:00Z' })] });

    expect(written[0].date).toBe(TODAY);
    expect(written[0].needsReview).toBe(true);
  });

  it.each([TODAY, '2026-10-25', '2024-02-29'])('«%s» stays as it is, nothing to check', async date => {
    const { written } = await write({ transactions: [coffee({ date })] });

    expect(written[0].date).toBe(date);
    expect(written[0].needsReview).toBe(false);
  });

  it('the parser no longer turns «04.11.2026» into 2026-04-11 or anything else', async () => {
    const parsed = parse(answer([{ intent: 'transaction', amount: 25000, category: 'Кафе', type: 'expense', date: '04.11.2026' }]));

    const { written } = await write(parsed);

    expect(written[0].date).toBe(TODAY);
  });
});

describe('the date of an item named without an amount is checked as well', () => {
  const taxi = (date: string): ItemWithoutAmount => ({ description: 'такси', category: 'Транспорт', type: 'expense', date });

  it('a future or foreign date is the day of input, to check; a real one stays', async () => {
    const { result } = await write({
      transactions: [coffee()],
      withoutAmount: [taxi('2026-11-25'), taxi('31.10.2026'), taxi('2026-11-02')],
    }, 'кофе 25000, такси, такси, такси');

    expect(result.withoutAmount?.map(item => [item.date, item.needsReview])).toEqual([
      [TODAY, true], [TODAY, true], ['2026-11-02', undefined],
    ]);
  });

  it('a voice with only such items has them checked too', async () => {
    jest.spyOn(fs, 'access').mockResolvedValue(undefined);
    jest.spyOn(fs, 'rename').mockResolvedValue(undefined);
    jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);
    const parser = {
      transcribe: jest.fn().mockResolvedValue('такси'),
      analyzeInput: jest.fn().mockResolvedValue({ transactions: [], debts: [], withoutAmount: [taxi('2026-12-01')] }),
      analyzeTransactions: jest.fn(),
    } as unknown as TranscriptionService;
    const { useCase } = creator();

    const result = await new ProcessVoiceInputUseCase(parser, useCase).execute({
      filePath: '/nowhere/voice.ogg', userId: 'user-1', source: 'telegram', today: TODAY,
    });

    expect(result.withoutAmount?.map(item => [item.date, item.needsReview])).toEqual([[TODAY, true]]);
    jest.restoreAllMocks();
  });

  it('the record written once the amount is known is to check', async () => {
    const { useCase, execute } = creator();
    const parser = { analyzeInput: jest.fn(), analyzeTransactions: jest.fn(), transcribe: jest.fn() } as unknown as TranscriptionService;

    await new ProcessTextInputUseCase(parser, useCase).executeWithAmount(
      { ...taxi(TODAY), needsReview: true },
      { amount: 18000, currency: 'UZS', text: '18000' },
      'user-1',
      { source: 'miniapp', today: TODAY }
    );

    expect(execute.mock.calls[0][0].needsReview).toBe(true);
  });
});

describe('a type outside the contract', () => {
  it('is an expense, to check', async () => {
    const { written } = await write({ transactions: [coffee({ type: 'transfer' as never })] });

    expect(written[0].type).toBe('expense');
    expect(written[0].needsReview).toBe(true);
  });
});

describe('the prompt', () => {
  it('reads «25го» as the nearest 25th not after today, as a weekday', () => {
    const prompt = OPENAI_PROMPTS.RU.USER_ANALYZE_TRANSACTIONS('');

    expect(prompt).not.toContain('следующего месяца');
    expect(prompt).toMatch(/"25го", "25 числа" = ближайшее 25-е число не позже сегодняшнего/);
  });
});

/**
 * gpt-4.1-mini dates «коммуналка 25го» on the 18th as the 25th of this month even with the rule in the prompt (3 runs
 * of 3, 2026-12-03), so the writer reads the day the phrase names itself.
 */
describe('«25го» is the nearest 25th not after the day of input, whatever the AI dated it', () => {
  it.each([
    ['коммуналка 25го 320000', '2026-11-25', '2026-10-25'],
    ['коммуналка 25-го 320000', '2026-11-25', '2026-10-25'],
    ['аренда 30 числа 5000000', '2026-11-30', '2026-10-30'],
    ['интернет 31го 150000', '2026-11-31', '2026-10-31'],
  ])('«%s» dated %s is %s, nothing to check', async (text, date, expected) => {
    const { written } = await write({ transactions: [coffee({ date })] }, text);

    expect(written[0].date).toBe(expected);
    expect(written[0].needsReview).toBe(false);
  });

  it('a day of this month that has come stays', async () => {
    const { written } = await write({ transactions: [coffee({ date: '2026-11-02' })] }, 'коммуналка 2го 320000');

    expect(written[0].date).toBe('2026-11-02');
    expect(written[0].needsReview).toBe(false);
  });

  it('a future date of another day than the phrase names is to check', async () => {
    const { written } = await write({ transactions: [coffee({ date: '2026-11-20' })] }, 'коммуналка 25го 320000');

    expect(written[0].date).toBe(TODAY);
    expect(written[0].needsReview).toBe(true);
  });

  it('two named days decide nothing', async () => {
    const { written } = await write({ transactions: [coffee({ date: '2026-11-25' })] }, 'коммуналка 25го 320000 и свет 10го 50000');

    expect(written[0].date).toBe(TODAY);
    expect(written[0].needsReview).toBe(true);
  });
});
