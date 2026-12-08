import { EventEmitter } from 'events';
import type { NextFunction, Request, Response } from 'express';
import { errorHandler, requestLogger } from '../src/delivery/web/express/middleware/errorMiddleware';
import { captureLogLines, LogCapture } from './helpers/logLines';

/**
 * #269: the HTTP log wrote `req.url`, query and all — and the history search sends what the user looks for there
 * (`/transactions/history?q=…`). The lines keep the path; the query stays out.
 */
const SEARCH = 'Алишер';

function request(): Request {
  return {
    method: 'GET',
    url: `/transactions/history?q=${encodeURIComponent(SEARCH)}`,
    path: '/transactions/history',
    body: {},
    params: {},
    ip: '127.0.0.1',
    get: () => 'jest',
  } as unknown as Request;
}

function response(): Response & EventEmitter {
  const res = new EventEmitter() as Response & EventEmitter;
  res.statusCode = 200;
  res.status = jest.fn(() => res) as unknown as Response['status'];
  res.json = jest.fn(() => res) as unknown as Response['json'];
  return res;
}

function expectNoQuery(lines: string[]): void {
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(line).not.toContain(SEARCH);
    expect(line).not.toContain(encodeURIComponent(SEARCH));
    expect(line).not.toContain('?q=');
  }
}

describe('the HTTP log keeps the path, not the query (#269)', () => {
  let capture: LogCapture;

  beforeEach(() => {
    capture = captureLogLines();
  });

  afterEach(() => {
    capture.restore();
    jest.useRealTimers();
  });

  it('a request and its answer, a slow one too', async () => {
    // Only the clock: Winston's streams still deliver the lines
    jest.useFakeTimers({ now: new Date('2026-11-04T09:00:00.000Z'), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const res = response();
    const next = jest.fn() as NextFunction;

    requestLogger(request(), res, next);
    jest.setSystemTime(new Date('2026-11-04T09:00:06.000Z'));
    res.emit('finish');

    const lines = await capture.lines();
    expectNoQuery(lines);
    expect(lines.some(line => line.includes('GET /transactions/history - 200'))).toBe(true);
    expect(lines.some(line => line.includes('Slow request detected') && line.includes('/transactions/history'))).toBe(true);
    expect(next).toHaveBeenCalled();
  });

  it('a request that failed', async () => {
    const res = response();

    errorHandler(new Error('database is locked'), request(), res, jest.fn());

    const lines = await capture.lines();
    expectNoQuery(lines);
    expect(lines.some(line => line.includes('Express error handler') && line.includes('/transactions/history'))).toBe(true);
    expect(res.status).toHaveBeenCalledWith(500);
  });
});

/**
 * #831: one «Request» line per answer with the route's template, the method, the status and the time — what the SLOs
 * and the dashboard count — never the id in the path or the query.
 */
describe('the «Request» line of each answer (#831)', () => {
  let capture: LogCapture;
  let server: import('http').Server;
  let base: string;

  beforeEach(async () => {
    capture = captureLogLines();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const express = require('express') as typeof import('express');
    const records = express.Router();
    records.get('/', (_req, res) => { res.json([]); });
    records.get('/:id', (_req, res) => { res.json({}); });
    records.post('/:id/fail', (_req, res) => { res.status(503).json({}); });
    const api = express.Router();
    api.use(requestLogger);
    api.use('/transactions', records);
    api.use('*', (_req, res) => { res.status(404).json({}); });
    const app = express();
    app.use('/api', api);
    await new Promise<void>(resolve => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address() as import('net').AddressInfo;
    base = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    capture.restore();
    await new Promise(resolve => server.close(resolve));
  });

  async function linesAfter(method: string, path: string): Promise<string[]> {
    await fetch(`${base}${path}`, { method });
    // The line is written on «finish», a moment after the answer reaches the client
    await new Promise(resolve => setTimeout(resolve, 20));
    return (await capture.lines()).filter(line => line.includes('Request'));
  }

  it('names the template, not the id or the query', async () => {
    const lines = await linesAfter('GET', `/api/transactions/3f2b9c1e-1111-4222-8333-444455556666?q=${encodeURIComponent(SEARCH)}`);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\S*info\S* \[HTTP\] Request/);
    expect(lines[0]).toContain('"route":"/api/transactions/:id"');
    expect(lines[0]).toContain('"method":"GET"');
    expect(lines[0]).toContain('"status":200');
    expect(lines[0]).toMatch(/"durationMs":\d+(\.\d)?/);
    expect(lines[0]).not.toContain('3f2b9c1e');
    expect(lines[0]).not.toContain(SEARCH);
  });

  it('the root of a router is its mount path', async () => {
    const lines = await linesAfter('GET', '/api/transactions');

    expect(lines[0]).toContain('"route":"/api/transactions"');
  });

  it('a 5xx is a warn line', async () => {
    const lines = await linesAfter('POST', '/api/transactions/abc/fail');

    expect(lines[0]).toMatch(/^\S*warn\S* \[HTTP\] Request/);
    expect(lines[0]).toContain('"route":"/api/transactions/:id/fail"');
    expect(lines[0]).toContain('"status":503');
  });

  it('a path no route matched is «unmatched», not the path', async () => {
    const lines = await linesAfter('GET', '/api/nothing/here');

    expect(lines[0]).toContain('"route":"unmatched"');
    expect(lines[0]).toContain('"status":404');
    expect(lines[0]).not.toContain('nothing/here');
  });
});
