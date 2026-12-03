import { OpenAITranscriptionService } from '../src/modules/voiceProcessing/infrastructure/openAITranscriptionService';
import { ParsedRecordWriter } from '../src/modules/voiceProcessing/application/writeParsedRecords';
import { AnalysisResult } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { CreateTransactionUseCase } from '../src/modules/transaction/application/createTransaction';
import { detectPaymentHints, stripPaymentWords } from '../src/modules/voiceProcessing/domain/paymentHints';
import { namesDollarAdjective } from '../src/modules/voiceProcessing/domain/textAmounts';
import { registerLoggerFactory } from '../src/shared/application/logging';
import type { ILogger } from '../src/shared/domain/ports/Logger';

const silent: ILogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
jest.mock('../src/shared/infrastructure/logging', () => ({
  ...jest.requireActual('../src/shared/infrastructure/logging'),
  createLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
}));
registerLoggerFactory(() => silent);

/**
 * #551: the Uzbek forms of «карта» in Cyrillic — «картаси», «картадан», «картасидан», «картага», «картада», «картани» —
 * are card words, as the Latin «kartasi», «kartadan» are: «такси 30000 доллар картадан» is 30 000 сум paid by card.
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

async function write(parsed: AnalysisResult, text: string): Promise<Written[]> {
  const execute = jest.fn(async (_transaction: any, options: any) => {
    options?.onResolved?.({ category: { id: 'cat-1', name: 'Транспорт', presetKey: 'transport', type: 'expense', isOther: false } });
    return { success: true, data: 'tx-1' };
  });
  await new ParsedRecordWriter({ execute } as unknown as CreateTransactionUseCase).writeParsed(
    parsed,
    { text, input: 'text', source: 'miniapp', userId: 'user-1', fastPath: false, learned: new Map(), today: TODAY }
  );
  return execute.mock.calls.map(call => [call[0].amount, call[0].currency, call[0].needsReview]);
}

describe('#551 Uzbek Cyrillic forms of «карта» are card words', () => {
  it.each([
    'такси 30000 картаси билан',
    'такси 30000 картадан',
    'такси 30000 картасидан',
    'такси 30000 картага',
    'такси 30000 картада',
    'такси 30000 картани',
    'такси 30000 картамдан',
    // Latin, as before
    'taksi 30000 kartasidan',
    'taksi 30000 kartani',
  ])('«%s» names a card', text => {
    expect(detectPaymentHints(text)).toEqual({ kind: 'card' });
  });

  it.each([
    'картошка 30000',
    'картина 300000',
    'картон 5000',
    'картридж 150000',
  ])('«%s» names no card', text => {
    expect(detectPaymentHints(text)).toEqual({});
  });

  it('the card word is taken out of the text', () => {
    expect(stripPaymentWords('такси 30000 картадан')).toBe('такси 30000');
  });
});

describe('#551 «доллар картадан» is a dollar card, not dollars', () => {
  it.each([
    'такси 30000 доллар картадан',
    'такси 30000 доллар картасидан',
    'такси 30000 доллар картаси билан',
    'такси 30000 доллор картадан',
  ])('«%s» names the card, not the currency', text => {
    expect(detectPaymentHints(text)).toEqual({ kind: 'card' });
    expect(namesDollarAdjective(text)).toBe(true);
  });

  it.each([
    // Without a card «доллар» is the currency
    ['такси 30 доллар', { currency: 'USD' }],
    // «картошка» is no card: «доллар» before it is the unit
    ['картошка 5 доллар картошка', { currency: 'USD' }],
  ])('«%s» → %j', (text, hints) => {
    expect(detectPaymentHints(text)).toEqual(hints);
  });

  it.each<[string, Item, Written]>([
    ['такси 30000 доллар картадан', { amount: 30000 }, [30000, 'UZS', false]],
    ['такси 30000 доллар картасидан', { amount: 30000 }, [30000, 'UZS', false]],
    ['такси 30000 доллар картадан', { amount: 30000, currency: 'USD' }, [30000, 'USD', true]],
    ['такси 30 доллар картадан', { amount: 30 }, [30000, 'UZS', true]],
    ['такси 30 доллар', { amount: 30 }, [30, 'USD', false]],
  ])('«%s» answered %j is %j', async (text, fields, expected) => {
    expect(await write(answer(fields), text)).toEqual([expected]);
  });
});
