import type { ErrorEvent } from '@sentry/node';
import { scrubEvent, startErrorTracking } from '../src/shared/infrastructure/observability/errorTracking';

/** #704: what leaves the server for the error tracker — the error, not the request, the user or the breadcrumbs. */
describe('error tracking', () => {
  it('is off without a DSN and under Jest', () => {
    expect(startErrorTracking({ NODE_ENV: 'production' })).toBe(false);
    expect(startErrorTracking({ NODE_ENV: 'test', ERROR_TRACKING_DSN: 'https://k@example.invalid/1' })).toBe(false);
  });

  it('sends the method and the path, never the query, body, headers, cookies, user or breadcrumbs', () => {
    const event: ErrorEvent = {
      type: undefined,
      message: 'Failed for sk-abcdefghijklmnopqrstuvwxyz123',
      request: {
        method: 'GET',
        url: 'https://kapelka.example/api/transactions/history?q=Rayhon',
        query_string: 'q=Rayhon',
        data: { note: 'Обед' },
        headers: { authorization: 'Bearer x' },
        cookies: { daftar_session: 's' },
      },
      user: { id: '1', username: 'shukur' },
      breadcrumbs: [{ message: 'https://api.telegram.org/file/bot123:abc/x.oga' }],
      server_name: 'kapelka-vps.tailnet',
      extra: { logMessage: 'ok', token: 'secret-value-123' },
      exception: {
        values: [{
          type: 'Error',
          value: 'token 123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA failed',
          stacktrace: { frames: [{ filename: 'dist/x.js', vars: { amount: 120000 } }] },
        }],
      },
    };

    const sent = JSON.stringify(scrubEvent(event));

    for (const leak of ['Rayhon', 'Обед', 'Bearer', 'daftar_session', 'shukur', 'api.telegram.org', 'tailnet', 'secret-value-123',
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'sk-abcdefghijklmnopqrstuvwxyz123', '120000']) {
      expect(sent).not.toContain(leak);
    }
    expect(scrubEvent(event).request).toEqual({ method: 'GET', url: '/api/transactions/history' });
  });
});
