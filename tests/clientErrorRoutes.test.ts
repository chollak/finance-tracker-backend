import { clientErrorReport } from '../src/delivery/web/express/routes/clientErrorRoutes';

/** #704: what the server takes from a client's error report — and what it drops. */
describe('clientErrorReport', () => {
  it('keeps the platform, kind, name, message, stack, path and version, without the addresses in them', () => {
    const report = clientErrorReport({
      platform: 'webapp',
      kind: 'render',
      name: 'TypeError',
      message: 'x is undefined at https://kapelka.tail1234.ts.net/assets/index-abc.js:1:2',
      stack: 'at f (https://kapelka.tail1234.ts.net/assets/index-abc.js:1:2)',
      path: '/history',
      appVersion: '1.2.3',
    });

    expect(report).toEqual({
      platform: 'webapp',
      kind: 'render',
      name: 'TypeError',
      message: 'x is undefined at /assets/index-abc.js:1:2',
      stack: 'at f (/assets/index-abc.js:1:2)',
      path: '/history',
      appVersion: '1.2.3',
    });
  });

  it('refuses what is not a report and drops fields of the wrong shape', () => {
    expect(clientErrorReport(null)).toBeNull();
    expect(clientErrorReport({ platform: 'android', kind: 'render', message: 'x' })).toBeNull();
    expect(clientErrorReport({ platform: 'webapp', kind: 'render', message: '  ' })).toBeNull();

    const report = clientErrorReport({ platform: 'ios', kind: 'error', name: '<script>', message: 'm'.repeat(1000), path: '/a?q=secret' });
    expect(report?.name).toBe('Error');
    expect(report?.message).toHaveLength(300);
    expect(report?.path).toBeUndefined();
  });
});
