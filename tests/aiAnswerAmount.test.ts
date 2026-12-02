import { OpenAITranscriptionService } from '../src/modules/voiceProcessing/infrastructure/openAITranscriptionService';
import { ParsedRecordWriter } from '../src/modules/voiceProcessing/application/writeParsedRecords';
import { checkAiAnswer } from '../src/modules/voiceProcessing/application/checkAiAnswer';
import { AnalysisResult, ParsedTransaction } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { CreateTransactionUseCase } from '../src/modules/transaction/application/createTransaction';
import { registerLoggerFactory } from '../src/shared/application/logging';
import type { ILogger } from '../src/shared/domain/ports/Logger';

// Every line of both loggers — the parser's Winston one and the application one — recorded, to read what they keep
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
 * #506: an amount the AI sends as a string that is no plain number is read with «к», «тыс», «млн» and «$» as a phrase
 * writes them; what does not read as one amount is written to check. A plain number gets no flag. An amount that is
 * the number of a «1,5 млн» of the phrase without its «млн» is the phrase's, to check. An ISO time is moved to the
 * day of the month the phrase names, as a date is.
 */

const TODAY = '2026-11-04';

type ParseResponse = (content: string, today?: string) => AnalysisResult;
const parse: ParseResponse = (content, today = TODAY) =>
  (new OpenAITranscriptionService('test-api-key') as unknown as { parseAnalysisResponse: ParseResponse })
    .parseAnalysisResponse(content, today);

const answer = (items: unknown[]) => JSON.stringify({ items });
const parsedOne = (item: Record<string, unknown>) =>
  parse(answer([{ intent: 'transaction', category: 'Кафе', type: 'expense', description: 'кофе', ...item }]));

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

async function write(parsed: Partial<AnalysisResult>, text: string) {
  const { useCase, execute } = creator();
  await new ParsedRecordWriter(useCase).writeParsed(
    { transactions: [], debts: [], ...parsed },
    { text, input: 'text', source: 'miniapp', userId: 'user-1', fastPath: false, learned: new Map(), today: TODAY }
  );
  return execute.mock.calls.map(call => call[0]);
}

describe('a plain number gets no flag', () => {
  it.each<[unknown, number]>([
    [25000, 25000],
    [4.5, 4.5],
    ['25000', 25000],
    ['25 000', 25000],
    ['25.000', 25000],
    ['150,000', 150000],
    ['28 000,00', 28000],
    ['4.50', 4.5],
    [' 25000 ', 25000],
    ['-25000', -25000],
  ])('%p is %d', (amount, expected) => {
    const result = parsedOne({ amount });

    expect(result.transactions.map(t => [t.amount, t.needsReview])).toEqual([[expected, false]]);
  });
});

describe('a string with «к», «тыс», «млн» or a unit is read as a phrase writes it, nothing to check', () => {
  it.each<[string, number, 'UZS' | 'USD']>([
    ['25к', 25000, 'UZS'],
    ['25 к', 25000, 'UZS'],
    ['25k', 25000, 'UZS'],
    ['25 тыс', 25000, 'UZS'],
    ['25 тыс.', 25000, 'UZS'],
    ['25 тысяч', 25000, 'UZS'],
    ['1.5 млн', 1500000, 'UZS'],
    ['1,5 млн', 1500000, 'UZS'],
    ['2 млн сум', 2000000, 'UZS'],
    ['25000 сум', 25000, 'UZS'],
    ['25 000 UZS', 25000, 'UZS'],
    ['60$', 60, 'USD'],
    ['$60', 60, 'USD'],
    ['9.99 $', 9.99, 'USD'],
    ['1.500 млн', 1500000, 'UZS'],
  ])('«%s» is %d %s', (amount, expected, currency) => {
    const result = parsedOne({ amount });

    expect(result.transactions.map(t => [t.amount, t.currency, t.needsReview])).toEqual([[expected, currency, false]]);
  });

  it('«$» in the amount and «USD» as the currency agree', () => {
    const result = parsedOne({ amount: '60$', currency: 'USD' });

    expect(result.transactions.map(t => [t.amount, t.currency, t.needsReview])).toEqual([[60, 'USD', false]]);
  });
});

describe('a string that is no one amount is written to check', () => {
  it.each<[string, number]>([
    ['2 по 15000', 15000],
    ['около 25000', 25000],
    ['25000 или 30000', 30000],
    ['25 000, 18 000', 25000],
    ['60$ сум', 60],
    ['$60 сум', 60],
  ])('«%s» is %d, to check', (amount, expected) => {
    const result = parsedOne({ amount });

    expect(result.transactions.map(t => [t.amount, t.needsReview])).toEqual([[expected, true]]);
  });

  it('«$» in the amount against «UZS» as the currency is dollars, to check', () => {
    const result = parsedOne({ amount: '60$', currency: 'UZS' });

    expect(result.transactions.map(t => [t.amount, t.currency, t.needsReview])).toEqual([[60, 'USD', true]]);
  });

  it('«сум» in the amount against «USD» as the currency is сум, to check', () => {
    const result = parsedOne({ amount: '25000 сум', currency: 'USD' });

    expect(result.transactions.map(t => [t.amount, t.currency, t.needsReview])).toEqual([[25000, 'UZS', true]]);
  });

  it('a debt reported with such an amount is an expense to check', () => {
    const result = parse(answer([{ intent: 'debt', amount: '2 по 15000', personName: 'Али' }]));

    expect(result.transactions.map(t => [t.amount, t.needsReview])).toEqual([[15000, true]]);
  });

  it('a string that names no number is still an item without an amount', () => {
    const result = parsedOne({ amount: 'сколько-то' });

    expect(result.transactions).toEqual([]);
    expect(result.withoutAmount?.map(item => item.description)).toEqual(['кофе']);
  });
});

describe('a minus of any kind is a minus', () => {
  it.each(['−25000', '–25000', '−25к', '- 25000'])('«%s» is a negative amount in the parser', amount => {
    const result = parsedOne({ amount });

    expect(result.transactions.map(t => t.amount)).toEqual([-25000]);
  });

  it('a Unicode minus is written by its modulus, to check', async () => {
    const written = await write(parsedOne({ amount: '−25000' }), 'кофе 25000');

    expect(written.map(t => [t.amount, t.needsReview])).toEqual([[25000, true]]);
  });
});

describe('an amount that is the phrase\'s «1,5 млн» without its «млн» is the phrase\'s, to check', () => {
  it.each<[string, unknown, number]>([
    ['аренда 1,5 млн', '1,5', 1500000],
    ['аренда 1,5 млн', 1.5, 1500000],
    ['аренда 1.5 млн', 1.5, 1500000],
    ['кофе 25к', 25, 25000],
    ['кофе 25 тыс', '25', 25000],
  ])('«%s» answered %p is %d, to check', async (text, amount, expected) => {
    const written = await write(parsedOne({ amount }), text);

    expect(written.map(t => [t.amount, t.needsReview])).toEqual([[expected, true]]);
  });

  it.each<[string, number, number]>([
    ['аренда 1,5 млн', 1500000, 1500000],
    ['кофе 25к', 25000, 25000],
    ['кофе 25', 25, 25000],
    ['кофе 1,5', 1.5, 1500],
  ])('«%s» answered %d is %d, nothing to check', async (text, amount, expected) => {
    const written = await write({ transactions: [coffee({ amount })] }, text);

    expect(written.map(t => [t.amount, t.needsReview])).toEqual([[expected, false]]);
  });

  it('a number the phrase writes bare too is not moved: «кофе 25к и обед 25»', async () => {
    const written = await write(
      { transactions: [coffee({ amount: 25000 }), coffee({ amount: 25, description: 'обед' })] },
      'кофе 25к и обед 25'
    );

    expect(written.map(t => [t.amount, t.needsReview])).toEqual([[25000, false], [25000, false]]);
  });

  it('a dollar amount is not moved: «к» and «млн» of a phrase are сум', async () => {
    const written = await write({ transactions: [coffee({ amount: 25, currency: 'USD' })] }, 'кофе 25к');

    expect(written.map(t => [t.amount, t.currency, t.needsReview])).toEqual([[25, 'USD', false]]);
  });

  it('a negative one is the phrase\'s amount by its modulus, to check', async () => {
    const written = await write({ transactions: [coffee({ amount: -1.5 })] }, 'аренда 1,5 млн');

    expect(written.map(t => [t.amount, t.needsReview])).toEqual([[1500000, true]]);
  });
});

describe('an ISO time is moved to the day of the month the phrase names, as a date is', () => {
  it.each([
    ['коммуналка 25го 320000', '2026-11-25T10:00:00Z', '2026-10-25'],
    ['коммуналка 25-го 320000', '2026-11-25T10:00:00.000Z', '2026-10-25'],
    ['аренда 30 числа 5000000', '2026-11-30T00:00:00+05:00', '2026-10-30'],
    ['коммуналка 2го 320000', '2026-11-02T10:00:00Z', '2026-11-02'],
  ])('«%s» dated %s is %s, nothing to check', async (text, date, expected) => {
    const written = await write({ transactions: [coffee({ date })] }, text);

    expect(written.map(t => [t.date, t.needsReview])).toEqual([[expected, false]]);
  });

  it('an ISO time of another day than the phrase names, in the future, is to check', async () => {
    const written = await write({ transactions: [coffee({ date: '2026-11-20T10:00:00Z' })] }, 'коммуналка 25го 320000');

    expect(written.map(t => [t.date, t.needsReview])).toEqual([[TODAY, true]]);
  });
});

describe('the log says what was checked, never an amount or the phrase (#269)', () => {
  const lines = mockLogLines;

  beforeEach(() => { lines.length = 0; });

  it('an amount taken from the phrase is counted as such', async () => {
    await write({ transactions: [coffee({ amount: 1.5 })] }, 'аренда 1,5 млн');

    expect(lines).toContainEqual([
      'The AI answer was corrected before writing',
      { negativeAmount: 0, amount: 1, date: 0, type: 0, currency: 0 },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/1500000|1\.5|аренда/);
  });

  it('a string that is no one amount is logged by its kind only', () => {
    parsedOne({ amount: '2 по 15000' });

    expect(lines).toEqual([['The AI answer gave an amount to check', { amountType: 'string' }]]);
  });
});

describe('«60 USD», «60 долларов» are dollars, as «25000 UZS» is сум', () => {
  it.each(['60 USD', '60 usd', '60usd', '60 долларов', '60 доллар', '60 доллара', '60 dollars'])('«%s» is 60 USD', amount => {
    const result = parsedOne({ amount });

    expect(result.transactions.map(t => [t.amount, t.currency, t.needsReview])).toEqual([[60, 'USD', false]]);
  });

  it('«60 USD» is written in dollars though the phrase names none', async () => {
    const written = await write(parsedOne({ amount: '60 USD' }), 'кофе 60');

    expect(written.map(t => [t.amount, t.currency, t.needsReview])).toEqual([[60, 'USD', false]]);
  });

  it('«60 usd» against «UZS» as the currency is dollars, to check', () => {
    const result = parsedOne({ amount: '60 usd', currency: 'UZS' });

    expect(result.transactions.map(t => [t.amount, t.currency, t.needsReview])).toEqual([[60, 'USD', true]]);
  });
});

describe('a number of two different amounts of the phrase is not moved, but is to check', () => {
  it('«аренда 1,5 млн и кофе 1,5к» answered 1.5 keeps its amount, to check', async () => {
    const written = await write({ transactions: [coffee({ amount: 1.5 })] }, 'аренда 1,5 млн и кофе 1,5к');

    // 1.5 сум is written as 2: сум are whole
    expect(written.map(t => [t.amount, t.needsReview])).toEqual([[2, true]]);
  });

  it('is counted as a corrected amount in the log, without the values', async () => {
    mockLogLines.length = 0;
    await write({ transactions: [coffee({ amount: 1.5 })] }, 'аренда 1,5 млн и кофе 1,5к');

    expect(mockLogLines).toContainEqual([
      'The AI answer was corrected before writing',
      { negativeAmount: 0, amount: 1, date: 0, type: 0, currency: 0 },
    ]);
  });
});

describe('the type of the answer: income in any case is income, anything else an expense to check (#300, #506)', () => {
  const withType = (type: unknown) => (type === undefined ? {} : { type });
  const parsedTyped = (type: unknown) =>
    parse(answer([{ intent: 'transaction', amount: 25000, category: 'Кафе', description: 'кофе', ...withType(type) }]));
  const unpricedTyped = (type: unknown) =>
    parse(answer([{ intent: 'transaction', category: 'Транспорт', description: 'такси', ...withType(type) }]));

  it.each(['income', 'Income', 'INCOME', 'income ', ' income '])('«%s» is income, nothing to check', async type => {
    const written = await write(parsedTyped(type), 'зарплата 25000');

    expect(written.map(t => [t.type, t.semanticType, t.needsReview])).toEqual([['income', 'income', false]]);
  });

  it.each(['Expense', ' expense '])('«%s» is an expense, nothing to check', async type => {
    const written = await write(parsedTyped(type), 'кофе 25000');

    expect(written.map(t => [t.type, t.needsReview])).toEqual([['expense', false]]);
  });

  it.each<unknown>(['transfer', 'debt', '', '   ', 'доход', 42, null, undefined])('%p is an expense, to check', async type => {
    const written = await write(parsedTyped(type), 'кофе 25000');

    expect(written.map(t => [t.type, t.needsReview])).toEqual([['expense', true]]);
  });

  it('« Income» of an item without an amount is income, nothing to check', () => {
    const { withoutAmount } = checkAiAnswer(unpricedTyped(' Income'), 'такси', TODAY);

    expect(withoutAmount?.map(item => [item.type, item.semanticType, item.needsReview])).toEqual([['income', 'income', undefined]]);
  });

  it.each<unknown>(['transfer', '', undefined])('%p of an item without an amount is an expense, to check', type => {
    const { withoutAmount } = checkAiAnswer(unpricedTyped(type), 'такси', TODAY);

    expect(withoutAmount?.map(item => [item.type, item.needsReview])).toEqual([['expense', true]]);
  });
});
