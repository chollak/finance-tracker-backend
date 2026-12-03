import { OpenAITranscriptionService } from '../src/modules/voiceProcessing/infrastructure/openAITranscriptionService';
import { AnalysisResult } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { registerLoggerFactory } from '../src/shared/application/logging';
import type { ILogger } from '../src/shared/domain/ports/Logger';

const mockWarnings: unknown[][] = [];
// A declaration, not a const: the parser takes its logger at import, before this file's lines run
function mockRecordingLogger(): ILogger {
  const none = () => undefined;
  return { debug: none, info: none, error: none, warn: (...args: unknown[]) => { mockWarnings.push(args); } };
}
jest.mock('../src/shared/infrastructure/logging', () => ({
  ...jest.requireActual('../src/shared/infrastructure/logging'),
  createLogger: () => mockRecordingLogger(),
}));
registerLoggerFactory(mockRecordingLogger);

/**
 * #308: the prompt and `response_format: json_object` give only `{ "items": [...] }`. Any other shape — a bare array,
 * the old `{ "transactions": [...] }`, a single item — is no record, not an error.
 */

const TODAY = '2026-12-03';

type ParseResponse = (content: string, today?: string) => AnalysisResult;
const parse: ParseResponse = (content, today = TODAY) =>
  (new OpenAITranscriptionService('test-api-key') as unknown as { parseAnalysisResponse: ParseResponse })
    .parseAnalysisResponse(content, today);

const coffee = { amount: 25000, category: 'Кафе', type: 'expense', description: 'кофе', merchant: 'Bon' };

describe('the AI answer is read as { items } only (#308)', () => {
  it('reads the items of { items }', () => {
    const result = parse(JSON.stringify({ items: [coffee] }));
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0]).toMatchObject({ amount: 25000, category: 'Кафе', description: 'кофе' });
  });

  it.each([
    ['a bare array', [coffee]],
    ['the old { transactions }', { transactions: [coffee] }],
    ['a single item', coffee],
    ['items that are not a list', { items: coffee }],
  ])('reads %s as no record, without an error', (_name, answer) => {
    expect(parse(JSON.stringify(answer))).toEqual({ transactions: [], debts: [] });
  });

  it('warns with the shape of an answer without items — its type and top-level keys, never its content', () => {
    mockWarnings.length = 0;
    parse(JSON.stringify({ transactions: [coffee], note: 'кофе у Али' }));
    parse(JSON.stringify([coffee]));

    expect(mockWarnings).toEqual([
      ['The AI answer has no items', { answerType: 'object', keys: ['transactions', 'note'] }],
      ['The AI answer has no items', { answerType: 'array', keys: [] }],
    ]);
    expect(JSON.stringify(mockWarnings)).not.toMatch(/кофе|25000|Bon/);
  });

  it('does not warn about an answer with items, even empty ones', () => {
    mockWarnings.length = 0;
    parse(JSON.stringify({ items: [] }));
    expect(mockWarnings).toEqual([]);
  });

  it('caps the confidence of a record without a merchant at 0.6', () => {
    const [record] = parse(JSON.stringify({ items: [{ ...coffee, merchant: undefined, confidence: 0.9 }] })).transactions;
    expect(record.confidence).toBe(0.6);
  });
});
