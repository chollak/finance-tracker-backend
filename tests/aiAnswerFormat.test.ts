import { OpenAITranscriptionService } from '../src/modules/voiceProcessing/infrastructure/openAITranscriptionService';
import { AnalysisResult } from '../src/modules/voiceProcessing/domain/transcriptionService';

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

  it('caps the confidence of a record without a merchant at 0.6', () => {
    const [record] = parse(JSON.stringify({ items: [{ ...coffee, merchant: undefined, confidence: 0.9 }] })).transactions;
    expect(record.confidence).toBe(0.6);
  });
});
