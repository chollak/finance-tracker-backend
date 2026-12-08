import { checkApiContract } from './helpers/apiContract';

/**
 * #785: the checker every test server runs its answers through (tests/helpers/apiContract.ts). The answers of the real
 * routes are checked by their own tests; here — that it catches what it is for.
 */
describe('the API contract checker (#785)', () => {
  const category = {
    id: 'c1', userId: 'u1', type: 'expense', name: 'Кафе', color: 'peach',
    isHidden: false, isOther: false, sortOrder: 10, presetKey: 'cafe',
  };
  const ok = (data: unknown) => ({ success: true, data, timestamp: '2026-12-07T12:00:00.000Z' });

  it('takes an answer as the schema has it', () => {
    expect(() => checkApiContract('GET', '/api/categories?type=expense', 200, ok([category]))).not.toThrow();
  });

  it('refuses a field the schema does not have: the server cannot add one silently', () => {
    expect(() => checkApiContract('GET', '/api/categories', 200, ok([{ ...category, emoji: '☕' }])))
      .toThrow(/emoji/);
  });

  it('refuses a missing field and a wrong type', () => {
    const { presetKey: _presetKey, ...withoutKey } = category;
    expect(() => checkApiContract('GET', '/api/categories', 200, ok([withoutKey]))).toThrow(/presetKey/);
    expect(() => checkApiContract('GET', '/api/categories', 200, ok([{ ...category, sortOrder: '10' }]))).toThrow(/integer/);
  });

  it('finds a literal route before one with a parameter', () => {
    const totals = { ...ok({ items: [] }) };
    expect(() => checkApiContract('GET', '/api/transactions/frequent', 200, totals)).not.toThrow();
  });

  it('checks a refusal against the error envelope', () => {
    const refusal = { success: false, error: { code: 'NOT_FOUND', message: 'Category not found', timestamp: 'now' } };
    expect(() => checkApiContract('DELETE', '/api/categories/c1', 404, refusal)).not.toThrow();
    expect(() => checkApiContract('DELETE', '/api/categories/c1', 404, { error: 'x' })).toThrow(/success/);
  });

  it('leaves a route the schema does not describe yet alone', () => {
    expect(() => checkApiContract('GET', '/api/no-such-route', 200, { anything: true })).not.toThrow();
  });
});
