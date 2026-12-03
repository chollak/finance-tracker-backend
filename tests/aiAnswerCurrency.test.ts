import { OpenAITranscriptionService } from '../src/modules/voiceProcessing/infrastructure/openAITranscriptionService';
import { ParsedRecordWriter } from '../src/modules/voiceProcessing/application/writeParsedRecords';
import { AnalysisResult } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { CreateTransactionUseCase } from '../src/modules/transaction/application/createTransaction';
import { registerLoggerFactory } from '../src/shared/application/logging';
import type { ILogger } from '../src/shared/domain/ports/Logger';

const mockLogLines: unknown[][] = [];
// A declaration, not a const: the parser takes its logger at import, before this file's lines run
function mockRecordingLogger(): ILogger {
  const line = (...args: unknown[]) => { mockLogLines.push(args); };
  return { debug: line, info: line, warn: line, error: line };
}
jest.mock('../src/shared/infrastructure/logging', () => ({
  ...jest.requireActual('../src/shared/infrastructure/logging'),
  createLogger: () => mockRecordingLogger(),
}));
registerLoggerFactory(mockRecordingLogger);

/**
 * #514: the currency of the AI's answer is checked against the phrase. Dollars for a phrase that says «сум» and names
 * no dollar are to check; сум for an amount the phrase marks with «$» only are to check. The currency is kept: the
 * person decides. A phrase of two records in different currencies flags neither.
 */

const TODAY = '2026-11-04';

type ParseResponse = (content: string, today?: string) => AnalysisResult;
const parse: ParseResponse = (content, today = TODAY) =>
  (new OpenAITranscriptionService('test-api-key') as unknown as { parseAnalysisResponse: ParseResponse })
    .parseAnalysisResponse(content, today);

type Item = Record<string, unknown>;
const item = (fields: Item): Item => ({ intent: 'transaction', category: 'Кафе', type: 'expense', description: 'кофе', ...fields });
const answer = (...items: Item[]) => parse(JSON.stringify({ items: items.map(item) }));

async function write(parsed: AnalysisResult, text: string) {
  const execute = jest.fn(async (_transaction: any, options: any) => {
    options?.onResolved?.({ category: { id: 'cat-1', name: 'Кафе', presetKey: 'cafe', type: 'expense', isOther: false } });
    return { success: true, data: 'tx-1' };
  });
  await new ParsedRecordWriter({ execute } as unknown as CreateTransactionUseCase).writeParsed(
    parsed,
    { text, input: 'text', source: 'miniapp', userId: 'user-1', fastPath: false, learned: new Map(), today: TODAY }
  );
  return execute.mock.calls.map(call => [call[0].amount, call[0].currency, call[0].needsReview]);
}

describe('dollars for a phrase in сум that names no dollar are to check', () => {
  it.each<[string, Item]>([
    ['кофе 60000 сум', { amount: 60, currency: 'USD' }],
    ['кофе 60000 сум', { amount: '60 USD' }],
    ['кофе 60000 сум', { amount: '60$' }],
    ['кофе 60000 сўм', { amount: 60, currency: 'USD' }],
    ['кофе 60000 UZS', { amount: 60, currency: 'USD' }],
    ['кофе 60000сум', { amount: 60, currency: 'usd' }],
    ["kofe 60000 so'm", { amount: 60, currency: 'USD' }],
  ])('«%s» answered %j is dollars, to check', async (text, fields) => {
    expect(await write(answer(fields), text)).toEqual([[60, 'USD', true]]);
  });
});

describe('the currency the phrase names is nothing to check', () => {
  it.each<[string, Item, [number, string]]>([
    ['кофе $60', { amount: 60, currency: 'USD' }, [60, 'USD']],
    ['кофе 60$', { amount: '60$' }, [60, 'USD']],
    ['кофе 60 долларов', { amount: 60, currency: 'USD' }, [60, 'USD']],
    ['кофе 60 usd', { amount: 60, currency: 'USD' }, [60, 'USD']],
    ['кофе 60000 сум', { amount: 60000, currency: 'UZS' }, [60000, 'UZS']],
    ['кофе 60000 сум', { amount: 60000 }, [60000, 'UZS']],
    ['кофе 60000', { amount: 60000, currency: 'UZS' }, [60000, 'UZS']],
    // A phrase without a currency: the AI's dollars stand, as before #514
    ['кофе 60', { amount: 60, currency: 'USD' }, [60, 'USD']],
    // «сум» and «$» both: the phrase names a dollar, nothing to hold the AI to
    ['подписка 9.99$, в сумах по курсу', { amount: 9.99, currency: 'USD' }, [9.99, 'USD']],
    ['подписка 10 долларов или 125000 сўм', { amount: 10, currency: 'USD' }, [10, 'USD']],
    // «сумка» is no «сум»
    ['сумка 60$', { amount: 60, currency: 'USD' }, [60, 'USD']],
    ['сумка 60', { amount: 60, currency: 'USD' }, [60, 'USD']],
  ])('«%s» answered %j is %j, nothing to check', async (text, fields, [amount, currency]) => {
    expect(await write(answer(fields), text)).toEqual([[amount, currency, false]]);
  });

  it('one record in сум for a phrase with «$» is dollars, as the phrase says: the writer reads it (FT-103)', async () => {
    expect(await write(answer({ amount: 9.99, currency: 'UZS' }), 'подписка 9.99$')).toEqual([[9.99, 'USD', false]]);
  });
});

describe('two records in different currencies: each is checked against its own amount', () => {
  const text = 'кофе 25к и подписка 9.99$';

  it('«кофе 25к и подписка 9.99$» answered right flags neither', async () => {
    const parsed = answer({ amount: 25000, currency: 'UZS' }, { amount: 9.99, currency: 'USD', description: 'подписка' });

    expect(await write(parsed, text)).toEqual([[25000, 'UZS', false], [9.99, 'USD', false]]);
  });

  it.each([text, 'кофе 25к и подписка $9.99', 'кофе 25к и подписка 9.99 долларов', 'кофе 25к и подписка 9.99 usd'])(
    '«%s»: the dollar amount answered in сум is to check, the coffee is not',
    async phrase => {
      const parsed = answer({ amount: 25000 }, { amount: 9.99, currency: 'UZS', description: 'подписка' });

      // Сум are whole: 9.99 сум is written as 10, to check
      expect(await write(parsed, phrase)).toEqual([[25000, 'UZS', false], [10, 'UZS', true]]);
    }
  );

  it('the сум amount answered in dollars is to check, the subscription is not', async () => {
    const parsed = answer({ amount: 25000, currency: 'USD' }, { amount: 9.99, currency: 'USD', description: 'подписка' });

    expect(await write(parsed, 'кофе 25000 сум и подписка 9.99$')).toEqual([[25000, 'USD', true], [9.99, 'USD', false]]);
  });

  it('a number the phrase writes both in dollars and bare is not flagged in сум', async () => {
    const parsed = answer({ amount: 10 }, { amount: 10, currency: 'USD', description: 'подписка' });

    // 10 сум of an expense written bare is 10 000 (FT-185)
    expect(await write(parsed, 'кофе 10 и подписка 10$')).toEqual([[10000, 'UZS', false], [10, 'USD', false]]);
  });

  it('two records in сум of a phrase in сум, one answered in dollars, flag only that one', async () => {
    const parsed = answer({ amount: 25000 }, { amount: 18, currency: 'USD', description: 'такси' });

    expect(await write(parsed, 'кофе 25000 сум и такси 18000 сум')).toEqual([[25000, 'UZS', false], [18, 'USD', true]]);
  });
});

describe('«60 долларовый» is no unit of dollars', () => {
  it.each(['60 долларовый', '60 dollarish', '60 Долли'])('«%s» is 60 in the answer\'s currency, to check', amount => {
    const result = answer({ amount });

    expect(result.transactions.map(t => [t.amount, t.currency, t.needsReview])).toEqual([[60, 'UZS', true]]);
  });

  // Any form of the currency word is its unit, an oblique case too: «60 долларами», «60 dollarga» (#539)
  it.each(['60 доллар', '60 доллара', '60 долларов', '60 dollar', '60 dollars', '60 Долларов', '60 долларами', '60 dollarga'])('«%s» is 60 USD', amount => {
    const result = answer({ amount });

    expect(result.transactions.map(t => [t.amount, t.currency, t.needsReview])).toEqual([[60, 'USD', false]]);
  });
});

describe('the log counts a currency to check, never the phrase or an amount (#269)', () => {
  beforeEach(() => { mockLogLines.length = 0; });

  it('is counted as a currency', async () => {
    await write(answer({ amount: 60, currency: 'USD' }), 'кофе 60000 сум');

    expect(mockLogLines).toContainEqual([
      'The AI answer was corrected before writing',
      { negativeAmount: 0, amount: 0, date: 0, type: 0, currency: 1 },
    ]);
    expect(JSON.stringify(mockLogLines)).not.toMatch(/60|кофе|сум/);
  });
});
