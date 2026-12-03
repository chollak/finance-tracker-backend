import { describe, expect, it } from 'vitest';
import { requestFailure } from './requestFailure';

/**
 * #583: one rule for why a write failed, for the outbox (#422) and the record sheet (#577) alike — try again later,
 * the record is gone, or the server refused it for good.
 */
describe('requestFailure', () => {
  it('no answer, the session, a timeout, too many requests and the server itself: try again', () => {
    for (const statusCode of [0, 401, 408, 429, 500, 502, 503]) {
      expect(requestFailure({ statusCode, message: 'x' })).toBe('retry');
    }
  });

  it('a thrown error without a status is no answer either', () => {
    expect(requestFailure(new Error('boom'))).toBe('retry');
    expect(requestFailure(undefined)).toBe('retry');
    expect(requestFailure(null)).toBe('retry');
  });

  it('404: the record is gone', () => {
    expect(requestFailure({ statusCode: 404, message: 'Transaction not found' })).toBe('gone');
  });

  it('any other 4xx: refused for good', () => {
    for (const statusCode of [400, 403, 409, 413, 422]) {
      expect(requestFailure({ statusCode, message: 'x' })).toBe('refused');
    }
  });

  it('a status below 400 in an error: the server answered and will not take it (#588, as the outbox had it)', () => {
    for (const statusCode of [204, 301, 302, 304]) {
      expect(requestFailure({ statusCode, message: 'x' })).toBe('refused');
    }
  });
});
