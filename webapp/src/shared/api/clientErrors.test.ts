import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_REPORTS_PER_SESSION, reportClientError, resetClientErrorReports } from './clientErrors';

/** #704: an error the Mini App caught goes to POST /api/client-errors — once each, a few per session, never failing. */
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetClientErrorReports();
  fetchMock = vi.fn(async () => new Response('{}', { status: 202 }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function sentBodies(): Array<Record<string, unknown>> {
  return fetchMock.mock.calls.map(call => JSON.parse((call[1] as RequestInit).body as string));
}

describe('reportClientError', () => {
  it('sends the name, message, stack and path of the screen, not its query', () => {
    vi.stubGlobal('window', { location: { pathname: '/history', search: '?q=Rayhon' } });
    const error = new TypeError("Cannot read properties of undefined (reading 'amount')");

    reportClientError(error, 'render');

    expect(fetchMock).toHaveBeenCalledWith('/api/client-errors', expect.objectContaining({ method: 'POST', keepalive: true }));
    const [body] = sentBodies();
    expect(body).toEqual(expect.objectContaining({ platform: 'webapp', kind: 'render', name: 'TypeError', path: '/history' }));
    expect(JSON.stringify(body)).not.toContain('Rayhon');
  });

  it('reports the same error once and stops after the session’s limit', () => {
    reportClientError(new Error('same'), 'error');
    reportClientError(new Error('same'), 'error');
    for (let i = 0; i < MAX_REPORTS_PER_SESSION + 5; i += 1) reportClientError(new Error(`e${i}`), 'rejection');

    expect(fetchMock).toHaveBeenCalledTimes(MAX_REPORTS_PER_SESSION);
  });

  it('never throws, whatever fetch does', () => {
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('no network'); }));
    expect(() => reportClientError('a string', 'rejection')).not.toThrow();
  });
});
