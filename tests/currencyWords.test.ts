import { OpenAITranscriptionService } from '../src/modules/voiceProcessing/infrastructure/openAITranscriptionService';
import { ParsedRecordWriter } from '../src/modules/voiceProcessing/application/writeParsedRecords';
import { AnalysisResult } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { CreateTransactionUseCase } from '../src/modules/transaction/application/createTransaction';
import { namesSum } from '../src/modules/voiceProcessing/domain/textAmounts';
import { detectPaymentHints } from '../src/modules/voiceProcessing/domain/paymentHints';
import { parseAmountReply } from '../src/delivery/messaging/telegram/utils/amountReply';
import { MINOR_PER_MAJOR } from '../src/shared/domain/money/money';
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
 * #520: one dictionary of currency words for the whole capture path — «сўм», «so'm», «сумов» are сум, «баксов»,
 * «долл», «USD» before the number are dollars — and an amount is matched against the phrase both by its value and by
 * the number as written («25» of «25к сум»). #519: the amount is pulled back only onto a number of its own currency —
 * «обмен 100$ по 12500 сум» is 100 USD, to check, never 12 500 USD.
 */

const TODAY = '2026-11-04';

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

const subscription = (fields: Item): Item => ({ description: 'подписка', ...fields });
const cinema = (fields: Item): Item => ({ description: 'кино', ...fields });

describe('#520 every form of сум marks an amount in сум', () => {
  it.each<[string, Item[], Written[]]>([
    // 1. «сўм», «so'm» in a phrase that names a dollar too
    ['кофе 60000 сўм и подписка 9.99$', [{ amount: 60000, currency: 'USD' }, subscription({ amount: 9.99, currency: 'USD' })],
      [[60000, 'USD', true], [9.99, 'USD', false]]],
    ["кофе 60000 so'm и подписка 9.99$", [{ amount: 60000, currency: 'USD' }, subscription({ amount: 9.99, currency: 'USD' })],
      [[60000, 'USD', true], [9.99, 'USD', false]]],
    // 2. «сумов»
    ['кофе 60 тысяч сумов', [{ amount: 60, currency: 'USD' }], [[60, 'USD', true]]],
    ['кофе 60000 сумов и подписка 9.99$', [{ amount: 60000, currency: 'USD' }, subscription({ amount: 9.99, currency: 'USD' })],
      [[60000, 'USD', true], [9.99, 'USD', false]]],
    // A number with «сумов» is written in full: 500 сум, not 500 000
    ['жвачка 500 сумов', [{ amount: 500 }], [[500, 'UZS', false]]],
  ])('«%s» answered %j is %j', async (text, items, expected) => {
    expect(await write(answer(...items), text)).toEqual(expected);
  });
});

describe('#520 «баксов», «долл», «USD» before the number mark an amount in dollars', () => {
  it.each<[string, Item, Written]>([
    ['обед 45 и кино 10 баксов', cinema({ amount: 10 }), [10, 'UZS', true]],
    ['обед 45 и кино 10 бакса', cinema({ amount: 10 }), [10, 'UZS', true]],
    ['обед 45 и кино 10 долл', cinema({ amount: 10 }), [10, 'UZS', true]],
    ['обед 45 и кино 10 долл.', cinema({ amount: 10 }), [10, 'UZS', true]],
    ['обед 45 и кино USD 10', cinema({ amount: 10 }), [10, 'UZS', true]],
    ['обед 45 и кино usd10', cinema({ amount: 10 }), [10, 'UZS', true]],
    // Answered right: nothing to check
    ['обед 45 и кино 10 баксов', cinema({ amount: 10, currency: 'USD' }), [10, 'USD', false]],
    ['обед 45 и кино USD 10', cinema({ amount: 10, currency: 'USD' }), [10, 'USD', false]],
  ])('«%s», the cinema answered %j, is %j; the lunch is 45 000 сум', async (text, film, expected) => {
    expect(await write(answer({ amount: 45, description: 'обед' }, film), text)).toEqual([[45000, 'UZS', false], expected]);
  });

  it.each(['кино 10 баксов', 'кино 10 долл', 'кино USD 10'])('one record «%s» answered 10 is 10 USD', async text => {
    expect(await write(answer(cinema({ amount: 10 })), text)).toEqual([[10, 'USD', false]]);
  });
});

describe('#520 an amount is matched by the number as written too', () => {
  it.each<[string, Item[], Written[]]>([
    ['кофе 25к сум и такси 15 долларов', [{ amount: 25, currency: 'USD' }, { amount: 15, currency: 'USD', description: 'такси' }],
      [[25, 'USD', true], [15, 'USD', false]]],
    ['кофе 25 тыс сўм и такси 15 долларов', [{ amount: 25, currency: 'USD' }, { amount: 15, currency: 'USD', description: 'такси' }],
      [[25, 'USD', true], [15, 'USD', false]]],
    ['такси 15к сум и подписка 9.99 баксов', [{ amount: 15000 }, subscription({ amount: 9.99 })],
      [[15000, 'UZS', false], [10, 'UZS', true]]],
    // Answered right: nothing to check
    ['кофе 25к сум и такси 15 долларов', [{ amount: 25000 }, { amount: 15, currency: 'USD', description: 'такси' }],
      [[25000, 'UZS', false], [15, 'USD', false]]],
    // «25» is written both bare-with-«к» and in dollars: which one is the coffee is not known, nothing is flagged
    ['кофе 25к и подписка 25$', [{ amount: 25000 }, subscription({ amount: 25, currency: 'USD' })],
      [[25000, 'UZS', false], [25, 'USD', false]]],
  ])('«%s» answered %j is %j', async (text, items, expected) => {
    expect(await write(answer(...items), text)).toEqual(expected);
  });
});

describe('#519 the amount is pulled back only onto a number of its own currency', () => {
  it.each<[string, Item, Written]>([
    ['обмен 100$ по 12500 сум', { amount: 100, currency: 'USD' }, [100, 'USD', true]],
    ['обмен 100$ по 12500 сум', { amount: 100 }, [100, 'USD', true]],
    ['обмен 100$ по 12500 сум', { amount: 12500, currency: 'USD' }, [100, 'USD', true]],
    ['обмен 100$ по 12500 сум', { amount: 12500 }, [100, 'USD', true]],
    ['обмен 100 долларов по 12500 сум', { amount: 100, currency: 'USD' }, [100, 'USD', true]],
    ['обмен $100 по курсу 12500 сум', { amount: 12500, currency: 'USD' }, [100, 'USD', true]],
    // A dollar amount answered as another number of the phrase is pulled back onto the dollars, as сум always were
    ['подписка 9.99$ заказ 123456', { amount: 123456, currency: 'USD' }, [9.99, 'USD', true]],
  ])('«%s» answered %j is %j', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });

  it.each<[string, Item, Written]>([
    // The сум case of the check is as before
    ['кофе 1234 сум 1788405366', { amount: 1788405366 }, [1234, 'UZS', true]],
    ['кофе 1234 сум', { amount: 1234 }, [1234, 'UZS', false]],
    ['подписка 10 долларов или 125000 сўм', { amount: 10, currency: 'USD' }, [10, 'USD', false]],
    ['подписка 9.99$', { amount: 9.99, currency: 'USD' }, [9.99, 'USD', false]],
    ['кофе 60000 сумов', { amount: 60000 }, [60000, 'UZS', false]],
    ['сумма 60000', { amount: 60000, currency: 'USD' }, [60000, 'USD', false]],
    ['сумка 60', { amount: 60, currency: 'USD' }, [60, 'USD', false]],
    ['2 билета по 50000 сум', { amount: 100000 }, [100000, 'UZS', false]],
  ])('«%s» answered %j is %j, as before', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });
});

describe('#520 the dictionary', () => {
  it.each(['60000 сум', '60000 сўм', "60000 so'm", '60000 som', '60000 сумов', '60000 UZS', 'в сумах', '60000сум'])(
    '«%s» names сум', text => {
      expect(namesSum(text)).toBe(true);
    }
  );

  it.each(['сумма 60000', 'сумка 60000', 'суммы', 'кофе 60000'])('«%s» names no сум', text => {
    expect(namesSum(text)).toBe(false);
  });

  it.each(['10 баксов', '10 долл', 'USD 10', '10$', 'в долларах', 'баксами'])('«%s» names dollars', text => {
    expect(detectPaymentHints(text).currency).toBe('USD');
  });

  it.each(['60 баксов', '60 долл', 'USD 60', '60 бакса'])('the AI\'s amount «%s» is 60 USD', amount => {
    const result = answer({ amount });

    expect(result.transactions.map(t => [t.amount, t.currency, t.needsReview])).toEqual([[60, 'USD', false]]);
  });

  it.each(['145 000 сумов', '145 000 сўм', '145к сумов'])('the answer «%s» to «Сколько?» is 145 000 сум', reply => {
    expect(parseAmountReply(reply, { currency: 'USD' })).toEqual({ kind: 'amount', amountMinor: 145000 * MINOR_PER_MAJOR, currency: 'UZS' });
  });

  it.each(['60 сумов', '60 сўм', "60 so'm"])('the AI\'s amount «%s» is 60 UZS', amount => {
    const result = answer({ amount, currency: 'UZS' });

    expect(result.transactions.map(t => [t.amount, t.currency, t.needsReview])).toEqual([[60, 'UZS', false]]);
  });
});

describe('#523 a dollar record whose amount is the phrase\'s number in dollars is not flagged', () => {
  it.each<[string, Item, Written]>([
    // However сум is written
    ['подписка 10 долларов или 125000 сум', { amount: 10, currency: 'USD' }, [10, 'USD', false]],
    ['подписка 10 долларов или 125000 сўм', { amount: 10, currency: 'USD' }, [10, 'USD', false]],
    ['подписка 10 долларов или 125000 сумов', { amount: 10, currency: 'USD' }, [10, 'USD', false]],
    ['телефон 500$ это 6 млн сум', { amount: 500, currency: 'USD' }, [500, 'USD', false]],
    ['телефон 500$ это 6 млн сум', { amount: 500 }, [500, 'USD', false]],
    // An exchange is to check all the same (FT-104)
    ['поменял 100$ по 12500 сум', { amount: 100, currency: 'USD' }, [100, 'USD', true]],
    ['обменял 100 долларов на 1.25 млн сум', { amount: 100, currency: 'USD' }, [100, 'USD', true]],
    ['100$ по курсу 12500 сумов', { amount: 100, currency: 'USD' }, [100, 'USD', true]],
    // The amount is no number in dollars: pulled back or flagged, as before
    ['подписка 10 долларов или 125000 сум', { amount: 125000, currency: 'USD' }, [10, 'USD', true]],
    ['подписка 10 долларов или 125000 сумов', { amount: 125000, currency: 'USD' }, [10, 'USD', true]],
    // In dollars, a number in сум of any spelling the amount is not is a reason to check
    ['в долларах: подписка 12, кофе 125000 сумов', { amount: 12, currency: 'USD' }, [12, 'USD', true]],
    ['в долларах: подписка 12, кофе 125000 сум', { amount: 12, currency: 'USD' }, [12, 'USD', true]],
    // The сум check reads the whole dictionary too
    ['кофе 1234 сумов 1788405366', { amount: 1788405366 }, [1234, 'UZS', true]],
    ['кофе 1234 сўм 1788405366', { amount: 1788405366 }, [1234, 'UZS', true]],
  ])('«%s» answered %j is %j', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });
});

describe('#523 «сума», «суму», «сумы» — a typo of «сумма» — are no сум', () => {
  it.each(['на суму 60', 'кофе на суму 60000', 'сумы 60', '60 сума', '60 суму', '60 сумы'])('«%s» names no сум', text => {
    expect(namesSum(text)).toBe(false);
  });

  it.each<[string, Item, Written]>([
    ['на суму 60', { amount: 60, currency: 'USD' }, [60, 'USD', false]],
    ['подписка на суму 60$', { amount: 60, currency: 'USD' }, [60, 'USD', false]],
    ['кофе на суму 60000', { amount: 60000 }, [60000, 'UZS', false]],
    // The forms that stay сум
    ['кофе 60000 сумов', { amount: 60, currency: 'USD' }, [60, 'USD', true]],
    ['кофе 60 в сумах', { amount: 60, currency: 'USD' }, [60, 'USD', true]],
  ])('«%s» answered %j is %j', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });
});

describe('#525 «сума», «суму», «сумы» answer a question about the amount as сум', () => {
  it.each<[string, number]>([
    ['145к сума', 145000],
    ['145 тыс суму', 145000],
    ['145 000 сумы', 145000],
    ['2 сума', 2],
    ['145к сумов', 145000],
  ])('the answer «%s» is %i сум, under a dollar record too', (reply, major) => {
    const expected = { kind: 'amount', amountMinor: major * MINOR_PER_MAJOR, currency: 'UZS' };
    expect(parseAmountReply(reply, { currency: 'USD' })).toEqual(expected);
    expect(parseAmountReply(reply, { currency: 'UZS' })).toEqual(expected);
  });

  it.each(['на суму 145к', 'сума 145к', '145к сума такси', '60$ сума'])('«%s» is no answer', reply => {
    expect(parseAmountReply(reply, { currency: 'UZS' })).toBeNull();
  });

  it('a phrase still reads «сума» as no сум (#523)', () => {
    expect(namesSum('кофе 145к сума')).toBe(false);
  });
});

describe('#525 more words of an exchange: a dollar record beside an amount in сум is to check', () => {
  it.each([
    'купил 100$ за 1250000 сум',
    'купила 100 долларов за 1.25 млн сум',
    'продал 100$ за 1250000 сум',
    'продал $100 по 12500 сум',
    'разменял 100$ на 1250000 сум',
    'размен 100$ 1250000 сум',
    'конвертировал 100$ в 1250000 сум',
    'конвертация 100$ 1250000 сум',
    '100$ курс 12500 сум',
    '100$ курс: 12 500 сум',
    '100$ по курсу 12500 сум',
    '100$ курсом 12500 сум',
    'курс 12500 сум за 100$',
    '100$ курс 12 500сум',
    '100$ → 1 250 000 сум',
    '100$ -> 1250000 сум',
  ])('«%s» answered 100 USD is 100 USD, to check', async text => {
    expect(await write(answer({ amount: 100, currency: 'USD' }), text)).toEqual([[100, 'USD', true]]);
  });

  it.each<[string, number]>([
    ['курсы английского 100$', 100],
    ['курсы английского 100$ это 1250000 сум', 100],
    ['курс английского 100$ это 1250000 сум', 100],
    ['купил наушники за 100$ это 1250000 сум', 100],
    ['конверт 100$ это 1250000 сум', 100],
    ['подписка 10 долларов или 125000 сум', 10],
    ['100$ = 1250000 сум', 100],
    ['оплатил курс 3 месяца 100$ и 50000 сум', 100],
    ['курс 2 недели 100$ и 50000 сум', 100],
  ])('«%s» answered %i USD is not flagged', async (text, amount) => {
    expect(await write(answer({ amount, currency: 'USD' }), text)).toEqual([[amount, 'USD', false]]);
  });

  it('an arrow between two amounts in сум flags nothing', async () => {
    expect(await write(answer({ amount: 25000 }), 'кофе 25000 сум → 30000 сум')).toEqual([[25000, 'UZS', false]]);
  });
});

describe('the log counts, never the phrase or an amount (#269)', () => {
  beforeEach(() => { mockLogLines.length = 0; });

  it('«обмен 100$ по 12500 сум» logs no value', async () => {
    await write(answer({ amount: 12500, currency: 'USD' }), 'обмен 100$ по 12500 сум');

    expect(mockLogLines.length).toBeGreaterThan(0);
    expect(JSON.stringify(mockLogLines)).not.toMatch(/100|12500|обмен|сум/);
  });
});
