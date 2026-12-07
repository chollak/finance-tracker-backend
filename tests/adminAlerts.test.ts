import { AdminAlerts, ALERTS_PER_HOUR, alertText, firstOwnFrame } from '../src/shared/infrastructure/logging/adminAlerts';
import { startAdminAlerts } from '../src/delivery/messaging/telegram/adminAlertsSetup';
import { createLogger, setErrorSink, winstonLogger } from '../src/shared/infrastructure/logging';
import type { ErrorLogEntry } from '../src/shared/infrastructure/logging';

/** #702: an error line as a Telegram message to the admins — once an hour per kind, twenty an hour at most, masked. */
const HOUR = 60 * 60 * 1000;

function entry(overrides: Partial<ErrorLogEntry> = {}): ErrorLogEntry {
  return { category: 'OPENAI', message: 'Parse failed', error: new Error('timeout'), errorMessage: 'timeout', ...overrides };
}

function alertsAt(clock: { now: number }) {
  const sent: string[] = [];
  const alerts = new AdminAlerts({ send: async text => void sent.push(text), now: () => clock.now });
  return { alerts, sent };
}

describe('AdminAlerts', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    setErrorSink('test', null);
  });

  it('tells a kind once an hour and counts its repeats into the next alert', async () => {
    const clock = { now: 0 };
    const { alerts, sent } = alertsAt(clock);

    expect(alerts.notify(entry())).toBe(true);
    clock.now = 10 * 60 * 1000;
    expect(alerts.notify(entry())).toBe(false);
    expect(alerts.notify(entry())).toBe(false);
    // Another kind is told at once
    expect(alerts.notify(entry({ category: 'DATABASE' }))).toBe(true);
    clock.now = HOUR + 1;
    expect(alerts.notify(entry())).toBe(true);
    await Promise.resolve();

    expect(sent).toHaveLength(3);
    expect(sent[2]).toContain('И ещё 2 раз с прошлой тревоги');
  });

  it('sends at most twenty alerts an hour', async () => {
    const clock = { now: 0 };
    const { alerts, sent } = alertsAt(clock);
    for (let i = 0; i < ALERTS_PER_HOUR + 5; i += 1) alerts.notify(entry({ message: `kind ${i}` }));
    await Promise.resolve();
    expect(sent).toHaveLength(ALERTS_PER_HOUR);
  });

  it('a failed send is reported, not thrown', async () => {
    const failed = jest.fn();
    const alerts = new AdminAlerts({ send: () => Promise.reject(new Error('403')), onSendFailed: failed });
    expect(() => alerts.notify(entry())).not.toThrow();
    await new Promise(resolve => setImmediate(resolve));
    expect(failed).toHaveBeenCalled();
  });

  it('says the category, the error, our frame and the request, with secrets masked', () => {
    const error = Object.assign(new Error('bad key sk-abcdefghijklmnopqrstuvwxyz123'), { code: 'E_AUTH' });
    error.stack = [
      'Error: bad key',
      '    at node:internal/process/task_queues:95:5',
      '    at Object.<anonymous> (/srv/app/node_modules/openai/core.js:10:1)',
      '    at parse (/home/kapelka/kapelka-live/dist/modules/voiceProcessing/application/parse.js:42:7)',
    ].join('\n');
    const text = alertText(entry({ error, errorMessage: error.message, requestId: 'tg-1001' }));

    expect(text).toContain('Kapelka: ошибка [OPENAI]');
    expect(text).toContain('Error (E_AUTH)');
    expect(text).toContain('Где: dist/modules/voiceProcessing/application/parse.js:42:7');
    expect(text).toContain('Запрос: tg-1001');
    expect(text).not.toContain('sk-abcdefghijklmnopqrstuvwxyz123');
  });

  it('finds no frame of ours in a stack of libraries only', () => {
    expect(firstOwnFrame('Error\n    at x (/a/node_modules/b.js:1:1)')).toBeUndefined();
  });

  it('gets the masked message of an error line and never its context', () => {
    jest.spyOn(winstonLogger, 'error').mockImplementation(() => winstonLogger);
    const sink = jest.fn();
    setErrorSink('test', sink);

    createLogger('TRANSACTION').error('Save failed', new Error('SQLITE_BUSY'), { note: 'Обед в Rayhon', amount: 120000 });

    expect(sink).toHaveBeenCalledTimes(1);
    const got = sink.mock.calls[0][0] as ErrorLogEntry;
    expect(got).toEqual(expect.objectContaining({ category: 'TRANSACTION', message: 'Save failed', errorMessage: 'SQLITE_BUSY' }));
    expect(JSON.stringify(got)).not.toContain('Rayhon');
    expect(JSON.stringify(got)).not.toContain('120000');
  });

  it('an error logged by a sink reaches no sink again', () => {
    jest.spyOn(winstonLogger, 'error').mockImplementation(() => winstonLogger);
    const logger = createLogger('TEST');
    const sink = jest.fn(() => logger.error('sink failed'));
    setErrorSink('test', sink);

    logger.error('first');

    expect(sink).toHaveBeenCalledTimes(1);
  });
});

describe('startAdminAlerts', () => {
  afterEach(() => setErrorSink('adminAlerts', null));

  it('is off without admins, with ADMIN_ALERTS=off and under Jest', () => {
    const telegram = { sendMessage: jest.fn() };
    expect(startAdminAlerts(telegram as never, { NODE_ENV: 'production' })).toBeNull();
    expect(startAdminAlerts(telegram as never, { NODE_ENV: 'production', ADMIN_TELEGRAM_IDS: '123456', ADMIN_ALERTS: 'off' })).toBeNull();
    expect(startAdminAlerts(telegram as never, { NODE_ENV: 'test', ADMIN_TELEGRAM_IDS: '123456' })).toBeNull();
  });

  it('sends every admin the alert of an error line', async () => {
    jest.spyOn(winstonLogger, 'error').mockImplementation(() => winstonLogger);
    jest.spyOn(winstonLogger, 'info').mockImplementation(() => winstonLogger);
    const telegram = { sendMessage: jest.fn().mockResolvedValue({}) };
    expect(startAdminAlerts(telegram as never, { NODE_ENV: 'production', ADMIN_TELEGRAM_IDS: '111111, 222222' })).not.toBeNull();

    createLogger('SYSTEM').error('Startup step failed', new Error('disk full'));
    await new Promise(resolve => setImmediate(resolve));

    expect(telegram.sendMessage).toHaveBeenCalledTimes(2);
    expect(telegram.sendMessage.mock.calls.map(call => call[0])).toEqual(['111111', '222222']);
    expect(telegram.sendMessage.mock.calls[0][1]).toContain('disk full');
    jest.restoreAllMocks();
  });
});
