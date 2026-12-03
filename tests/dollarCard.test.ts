import { OpenAITranscriptionService } from '../src/modules/voiceProcessing/infrastructure/openAITranscriptionService';
import { ParsedRecordWriter } from '../src/modules/voiceProcessing/application/writeParsedRecords';
import { AnalysisResult } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { CreateTransactionUseCase } from '../src/modules/transaction/application/createTransaction';
import { checkAiAnswer } from '../src/modules/voiceProcessing/application/checkAiAnswer';
import { namesExchange } from '../src/modules/voiceProcessing/domain/exchangeWords';
import { detectPaymentHints } from '../src/modules/voiceProcessing/domain/paymentHints';
import { registerLoggerFactory } from '../src/shared/application/logging';
import type { ILogger } from '../src/shared/domain/ports/Logger';

const silent: ILogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
jest.mock('../src/shared/infrastructure/logging', () => ({
  ...jest.requireActual('../src/shared/infrastructure/logging'),
  createLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
}));
registerLoggerFactory(() => silent);

/**
 * #546: «долларовой картой» names the card the money was paid with, not the currency of the amount — «такси 30к
 * долларовой картой» is 30 000 сум, never 30 000 USD. Dollars the phrase names only by the adjective are never written
 * unflagged. And three small false flags of #541's checks.
 */

const TODAY = '2026-12-03';

type ParseResponse = (content: string, today?: string) => AnalysisResult;
const parse: ParseResponse = (content, today = TODAY) =>
  (new OpenAITranscriptionService('test-api-key') as unknown as { parseAnalysisResponse: ParseResponse })
    .parseAnalysisResponse(content, today);

type Item = Record<string, unknown>;
const item = (fields: Item): Item => ({ intent: 'transaction', category: 'Транспорт', type: 'expense', description: 'такси', ...fields });
const answer = (...items: Item[]) => parse(JSON.stringify({ items: items.map(item) }));

type Written = [number, string, boolean];

async function write(parsed: AnalysisResult, text: string, fastPath = false): Promise<Written[]> {
  const execute = jest.fn(async (_transaction: any, options: any) => {
    options?.onResolved?.({ category: { id: 'cat-1', name: 'Транспорт', presetKey: 'transport', type: 'expense', isOther: false } });
    return { success: true, data: 'tx-1' };
  });
  await new ParsedRecordWriter({ execute } as unknown as CreateTransactionUseCase).writeParsed(
    parsed,
    { text, input: 'text', source: 'miniapp', userId: 'user-1', fastPath, learned: new Map(), today: TODAY }
  );
  return execute.mock.calls.map(call => [call[0].amount, call[0].currency, call[0].needsReview]);
}

describe('#546 «долларовой картой» names the card, not the currency of the amount', () => {
  it.each([
    ['такси 30 тысяч, плачу долларовой картой', { kind: 'card' }],
    ['такси 30к долларовой картой', { kind: 'card' }],
    ['кофе 25000 с долларовой карты', { kind: 'card' }],
    ['оплата 50000 с долларового счёта', {}],
    ['оплата 50000 с долларового счета', {}],
    // A unit of dollars still gives the amount its currency
    ['оплатил 20$ долларовой картой', { currency: 'USD', kind: 'card' }],
    ['оплатил 20 долларов с долларовой карты', { currency: 'USD', kind: 'card' }],
  ])('«%s» → %j', (text, hints) => {
    expect(detectPaymentHints(text)).toEqual(hints);
  });

  it.each<[string, Item, Written]>([
    ['такси 30 тысяч, плачу долларовой картой', { amount: 30000 }, [30000, 'UZS', false]],
    ['такси 30 тысяч, плачу долларовой картой', { amount: 30000, currency: 'UZS' }, [30000, 'UZS', false]],
    ['такси 30к долларовой картой', { amount: 30000 }, [30000, 'UZS', false]],
    ['кофе 25000 с долларовой карты', { amount: 25000 }, [25000, 'UZS', false]],
    ['оплата 50000 с долларового счёта', { amount: 50000 }, [50000, 'UZS', false]],
    // The AI's dollars, when the phrase names dollars only by the adjective: to check
    ['такси 30к долларовой картой', { amount: 30000, currency: 'USD' }, [30000, 'USD', true]],
    ['такси 20 долларовой картой', { amount: 20, currency: 'USD' }, [20, 'USD', true]],
    // Dollars given by an adjective that is no card: never unflagged
    ['заплатил 50 долларовыми купюрами', { amount: 50 }, [50, 'USD', true]],
    ['заплатил 50 долларовыми купюрами', { amount: 50, currency: 'USD' }, [50, 'USD', true]],
    // A unit of dollars beside the card: dollars, as before
    ['оплатил 20$ долларовой картой', { amount: 20 }, [20, 'USD', false]],
    ['оплатил 20$ долларовой картой', { amount: 20, currency: 'USD' }, [20, 'USD', false]],
  ])('«%s» answered %j is %j', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });

  it('the fast path writes «такси 30к долларовой картой» as 30 000 сум', async () => {
    const fast = answer({ amount: 30000, confidence: 1 });
    expect(await write(fast, 'такси 30к долларовой картой', true)).toEqual([[30000, 'UZS', false]]);
  });

  it.each<[string, Item, Written]>([
    ['кофе 5 dollarga', { amount: 5 }, [5, 'USD', false]],
    ['ноутбук 5к долларов', { amount: 5000 }, [5000, 'USD', false]],
    ['подписка 9.99$', { amount: 9.99 }, [9.99, 'USD', false]],
    ['кофе 5 dollarga', { amount: 5000 }, [5, 'USD', true]],
  ])('the units still give dollars: «%s» answered %j is %j', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });

  it('checking an answer twice changes nothing', () => {
    const once = checkAiAnswer(answer({ amount: 30000, currency: 'USD' }), 'такси 30к долларовой картой', TODAY);
    expect(checkAiAnswer(once, 'такси 30к долларовой картой', TODAY)).toEqual(once);
  });
});

describe('#546 small false flags of #541', () => {
  it.each([
    'поменял масло 20$ за 2 литра',
    'поменял масло 20$',
    'отель 300$ по 1000 за ночь',
    '100$ по 1000 штук',
  ])('«%s» names no exchange', text => {
    expect(namesExchange(text)).toBe(false);
  });

  it.each([
    'поменял 100$ по 12500 сум',
    'поменял 100 долларов на 1250000 сум',
    'поменял доллары по 12800',
    'поменял на сумы 100$',
    'разменял 100$ на 1250000 сум',
    'размен 100$ 1250000 сум',
    '100 долларов по 12800',
    '100$ по 12 800',
    '100 долларов по 12800 сум',
    'курс 12800 за доллар',
  ])('«%s» still names an exchange', text => {
    expect(namesExchange(text)).toBe(true);
  });

  it.each<[string, Item, Written]>([
    ['поменял масло 20$ за 2 литра', { amount: 20, currency: 'USD' }, [20, 'USD', false]],
    ['отель 300$ по 1000 за ночь', { amount: 300, currency: 'USD' }, [300, 'USD', false]],
    ['100$ по 1000 штук', { amount: 100, currency: 'USD' }, [100, 'USD', false]],
    // An exchange is still to check
    ['поменял 100$ по 12500 сум', { amount: 100, currency: 'USD' }, [100, 'USD', true]],
    ['100 долларов по 12800', { amount: 100, currency: 'USD' }, [100, 'USD', true]],
  ])('«%s» answered %j is %j', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });

  it('«кофе 2 чашки 5$» answered 2000 keeps 2000, to check: only a number in dollars is read as thousands', async () => {
    expect(await write(answer({ amount: 2000 }), 'кофе 2 чашки 5$')).toEqual([[2000, 'USD', true]]);
  });
});

describe('#546 review: an exchange with words between the verb and the money', () => {
  it.each([
    'поменял сегодня 100$ на 1 280 000 сум',
    'поменял вчера 100$ на 1280000 сум',
    'поменял в обменнике 100 долларов на 1 280 000 сум',
    'поменял у менялы 100$ на 1 280 000 сум',
    'разменял сегодня доллары на 1 280 000 сум',
  ])('«%s» names an exchange', text => {
    expect(namesExchange(text)).toBe(true);
  });

  it.each([
    'поменял масло 20$ за 2 литра',
    'поменял масло 300000 сум',
    'поменял сегодня 100$',
    'поменял масло долларовой картой 300000 сум',
  ])('«%s» names none: no dollars beside an amount in сум', text => {
    expect(namesExchange(text)).toBe(false);
  });

  it.each([
    'поменял сегодня 100$ на 1 280 000 сум',
    'поменял у менялы 100$ на 1 280 000 сум',
  ])('«%s» answered 100 USD is to check', async text => {
    expect(await write(answer({ amount: 100, currency: 'USD' }), text)).toEqual([[100, 'USD', true]]);
  });
});

describe('#546 review: «dollar karta» names the card', () => {
  it.each([
    ['taksi 30000 dollar kartadan', { kind: 'card' }],
    ['такси 30000 dollar kartasi bilan', { kind: 'card' }],
    ['такси 30000 доллар карта билан', { kind: 'card' }],
    ['taksi 30000 kartasidan', { kind: 'card' }],
    // Without a card «dollar» is the currency
    ['taksi 30 dollar', { currency: 'USD' }],
    ['kofe 5 dollar naqd', { currency: 'USD', kind: 'cash' }],
  ])('«%s» → %j', (text, hints) => {
    expect(detectPaymentHints(text)).toEqual(hints);
  });

  it.each<[string, Item, Written]>([
    ['taksi 30000 dollar kartadan', { amount: 30000 }, [30000, 'UZS', false]],
    ['такси 30000 dollar kartasi bilan', { amount: 30000 }, [30000, 'UZS', false]],
    ['taksi 30000 dollar kartadan', { amount: 30000, currency: 'USD' }, [30000, 'USD', true]],
    ['taksi 30 dollar', { amount: 30 }, [30, 'USD', false]],
  ])('«%s» answered %j is %j', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });
});

describe('#546 review: a bare number under a thousand beside a dollar card is to check', () => {
  it.each<[string, Item, Written]>([
    // 30 $ or 30 000 сум: both are readings, the person says
    ['такси 30 долларовой картой', { amount: 30 }, [30000, 'UZS', true]],
    ['taksi 30 dollar kartadan', { amount: 30 }, [30000, 'UZS', true]],
    // Written in full: nothing to guess
    ['такси 30к долларовой картой', { amount: 30000 }, [30000, 'UZS', false]],
    ['такси 30 тысяч долларовой картой', { amount: 30000 }, [30000, 'UZS', false]],
    // No dollar card: «кофе 45» is 45 000 сум, as before
    ['кофе 45', { amount: 45 }, [45000, 'UZS', false]],
  ])('«%s» answered %j is %j', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });
});

describe('#546 review: the cases mutations missed', () => {
  it('«100$ по 1000 шт» names no exchange', () => {
    expect(namesExchange('100$ по 1000 шт')).toBe(false);
  });

  it('«купил долларовой картой кофе за 25000 сум» names no exchange: the card is no dollars bought', () => {
    expect(namesExchange('купил долларовой картой кофе за 25000 сум')).toBe(false);
  });

  it.each([
    ['кофе 25000 с долларовой kartadan', { kind: 'card' }],
    ['кофе 25000 долларовой kartasi', { kind: 'card' }],
  ])('«%s» → %j: a Latin card after the adjective', (text, hints) => {
    expect(detectPaymentHints(text)).toEqual(hints);
  });
});
