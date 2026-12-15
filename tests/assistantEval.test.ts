import { loadAssistantPhrases, turnDifferences } from '../scripts/assistant-eval/score';
import { isValidDateOnly } from '../src/shared/domain/dates/dateOnly';

/** #896: the assistant's phrase set and its scoring, without the network; the real model is asked by the script. */
describe('assistant phrase set (#896)', () => {
  const set = loadAssistantPhrases();

  it('holds commands of each kind and questions, with valid days', () => {
    const kinds = set.phrases.map(item => item.expect.kind);
    expect(kinds.filter(kind => kind === 'change').length).toBeGreaterThanOrEqual(20);
    expect(kinds.filter(kind => kind === 'delete').length).toBeGreaterThanOrEqual(10);
    expect(kinds.filter(kind => kind === 'answer').length).toBeGreaterThanOrEqual(5);
    expect(new Set(set.phrases.map(item => item.phrase)).size).toBe(set.phrases.length);
    for (const item of set.phrases) {
      if (item.expect.kind === 'answer') continue;
      for (const day of [item.expect.target.from, item.expect.target.to]) {
        if (day !== undefined) expect(isValidDateOnly(day)).toBe(true);
      }
    }
  });

  it('scores a turn: the kind, the target and the changes', () => {
    const expected = set.phrases[0].expect;
    expect(expected.kind).toBe('change');
    if (expected.kind !== 'change') return;
    expect(turnDifferences(expected, { kind: 'change', target: expected.target, changes: expected.changes })).toEqual([]);
    expect(turnDifferences(expected, { kind: 'answer', text: '…' })).toEqual(['kind answer']);
    expect(turnDifferences(expected, { kind: 'change', target: { ...expected.target, amount: 24 }, changes: { amount: 35 } }))
      .toEqual(['amount', 'changes.amount']);
    expect(turnDifferences(
      { kind: 'delete', target: { words: ['korzinka', 'корзин'] } },
      { kind: 'delete', target: { words: ['Корзинка'] } },
    )).toEqual([]);
    expect(turnDifferences(
      { kind: 'delete', target: { from: '2026-12-01', to: '2026-12-08' } },
      { kind: 'delete', target: { from: '2026-12-01', to: '2026-12-31' } },
      '2026-12-08',
    )).toEqual([]);
  });

  it('scores an answer by a number it must mention (#978)', () => {
    const expected = { kind: 'answer' as const, mentions: ['7 200 000', '7,2 млн'] };
    expect(turnDifferences(expected, { kind: 'answer', text: 'Можно отложить 7\u00a0200 000 сум.' })).toEqual([]);
    expect(turnDifferences(expected, { kind: 'answer', text: 'Примерно 7,2 млн.' })).toEqual([]);
    expect(turnDifferences(expected, { kind: 'answer', text: 'Около 7 280 000 сум.' })).toEqual(['mentions']);
    expect(turnDifferences({ kind: 'answer' }, { kind: 'answer', text: 'что угодно' })).toEqual([]);
  });
});
