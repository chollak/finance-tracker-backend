import { OpenAITranscriptionService } from '../src/modules/voiceProcessing/infrastructure/openAITranscriptionService';
import { ParsedRecordWriter } from '../src/modules/voiceProcessing/application/writeParsedRecords';
import { AnalysisResult } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { CreateTransactionUseCase } from '../src/modules/transaction/application/createTransaction';
import { checkAiAnswer } from '../src/modules/voiceProcessing/application/checkAiAnswer';
import { namesExchange } from '../src/modules/voiceProcessing/domain/exchangeWords';
import { parseAmountReply } from '../src/delivery/messaging/telegram/utils/amountReply';
import { MINOR_PER_MAJOR } from '../src/shared/domain/money/money';
import { registerLoggerFactory } from '../src/shared/application/logging';
import type { ILogger } from '../src/shared/domain/ports/Logger';

const silent: ILogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
jest.mock('../src/shared/infrastructure/logging', () => ({
  ...jest.requireActual('../src/shared/infrastructure/logging'),
  createLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
}));
registerLoggerFactory(() => silent);

/**
 * #541, after #540: the money of a dollar phrase is checked against the phrase. An amount the AI gave that the phrase
 * does not write is to check when the phrase gives the record its dollars; «курс 12800 за доллар» and «100 долларов по
 * 12800» are an exchange; «60 долларовый» answers «Сколько?» with no dollars, as a phrase reads it.
 */

const TODAY = '2026-12-03';

type ParseResponse = (content: string, today?: string) => AnalysisResult;
const parse: ParseResponse = (content, today = TODAY) =>
  (new OpenAITranscriptionService('test-api-key') as unknown as { parseAnalysisResponse: ParseResponse })
    .parseAnalysisResponse(content, today);

type Item = Record<string, unknown>;
const item = (fields: Item): Item => ({ intent: 'transaction', category: 'Кафе', type: 'expense', description: 'кофе', ...fields });
const answer = (...items: Item[]) => parse(JSON.stringify({ items: items.map(item) }));

type Written = [number, string, boolean];

async function write(parsed: AnalysisResult, text: string): Promise<Written[]> {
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

describe('#541 an amount the dollar phrase does not write is to check', () => {
  it.each<[string, Item, Written]>([
    // The AI read «5» as thousands of сум: the phrase's 5, in dollars, to check
    ['кофе 5 dollarga', { amount: 5000 }, [5, 'USD', true]],
    ['кофе 5 долларов', { amount: 5000 }, [5, 'USD', true]],
    ['кофе 5 dollarga', { amount: 5000, currency: 'USD' }, [5, 'USD', true]],
    // No number of the phrase: the amount stays, to check
    ['кофе 5 dollarga', { amount: 7 }, [7, 'USD', true]],
    ['кофе 5$', { amount: 12 }, [12, 'USD', true]],
  ])('«%s» answered %j is %j', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });

  it.each<[string, Item, Written]>([
    ['кофе 5 dollarga', { amount: 5 }, [5, 'USD', false]],
    ['кофе 5 dollarga', { amount: 5, currency: 'USD' }, [5, 'USD', false]],
    ['подписка 9.99$', { amount: 9.99 }, [9.99, 'USD', false]],
    // A total in dollars the AI computed itself stays as before
    ['2 билета по 50$', { amount: 100, currency: 'USD' }, [100, 'USD', false]],
    // No dollar in the phrase: nothing new to check
    ['кофе 25к', { amount: 25000 }, [25000, 'UZS', false]],
    ['такси 30 тысяч', { amount: 30000 }, [30000, 'UZS', false]],
    ['обед 45 000', { amount: 45000 }, [45000, 'UZS', false]],
    ['кофе 45', { amount: 45 }, [45000, 'UZS', false]],
    ['кофе 45', { amount: 45000 }, [45000, 'UZS', false]],
    ['2 билета по 50000 сум', { amount: 100000 }, [100000, 'UZS', false]],
  ])('«%s» answered %j is %j, not flagged', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });

  it('several items keep the answer\'s currency: nothing new to check', async () => {
    const written = await write(
      answer({ amount: 25000 }, { amount: 9.99, currency: 'USD', description: 'подписка' }),
      'кофе 25к и подписка 9.99$'
    );
    expect(written).toEqual([[25000, 'UZS', false], [9.99, 'USD', false]]);
  });

  it('checking an answer twice changes nothing', () => {
    const once = checkAiAnswer(answer({ amount: 5000 }), 'кофе 5 dollarga', TODAY);
    expect(checkAiAnswer(once, 'кофе 5 dollarga', TODAY)).toEqual(once);
  });
});

describe('#541 «курс … за доллар» and «… долларов по 12800» are an exchange', () => {
  it.each([
    'курс 12800 за доллар',
    'курс 12 800 за 1 доллар',
    'курс 12800 сум за $',
    '100 долларов по 12800',
    '100$ по 12 800',
    '$100 по 12800',
    '100 долларов по 12.8к',
  ])('«%s» names an exchange', text => {
    expect(namesExchange(text)).toBe(true);
  });

  it.each([
    'курс английского 500к',
    'курсы английского 100$',
    'оплатил курс 3 месяца 100$',
    '2 билета по 50$',
    '10$ по 2 штуки',
    'курс 2 недели 100$ и 50000 сум',
  ])('«%s» names no exchange', text => {
    expect(namesExchange(text)).toBe(false);
  });

  it.each<[string, Item, Written]>([
    ['курс 12800 за доллар', { amount: 12800, currency: 'USD' }, [12800, 'USD', true]],
    ['курс 12800 за доллар', { amount: 1, currency: 'USD' }, [1, 'USD', true]],
    ['100 долларов по 12800', { amount: 100, currency: 'USD' }, [100, 'USD', true]],
    ['100 долларов по 12800', { amount: 12800, currency: 'USD' }, [100, 'USD', true]],
    ['100$ по 12 800', { amount: 100, currency: 'USD' }, [100, 'USD', true]],
  ])('«%s» answered %j is %j, to check', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });

  it.each<[string, Item, Written]>([
    ['курс английского 500к', { amount: 500000 }, [500000, 'UZS', false]],
    ['поменял масло 20$', { amount: 20, currency: 'USD' }, [20, 'USD', false]],
  ])('«%s» answered %j is %j, not flagged', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });
});

describe('#541 the dollar adjective answers «Сколько?» with no dollars, as in a phrase', () => {
  it.each(['60 долларовый', '60 долларовой', '60 долларовых'])('«%s» is no amount', reply => {
    expect(parseAmountReply(reply, { currency: 'UZS' })).toBeNull();
    expect(parseAmountReply(reply, { currency: 'USD' })).toBeNull();
  });

  it.each(['60 долларов', '60$', '60 dollarga', '60 долл'])('«%s» is still 60 USD', reply => {
    expect(parseAmountReply(reply, { currency: 'UZS' })).toEqual({ kind: 'amount', amountMinor: 60 * MINOR_PER_MAJOR, currency: 'USD' });
  });
});
