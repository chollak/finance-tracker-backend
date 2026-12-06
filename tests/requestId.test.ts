import express from 'express';
import type { AddressInfo } from 'net';
import { errorHandler } from '../src/delivery/web/express/middleware/errorMiddleware';
import { requestIdMiddleware } from '../src/delivery/web/express/middleware/requestIdMiddleware';
import { createLogger, requestIdFrom, runWithRequestContext, winstonLogger } from '../src/shared/infrastructure/logging';
import { ValidationError } from '../src/shared/domain/errors/AppError';

/** #701: one id per request — in the answer's header and every journal line of the request. */
describe('requestId', () => {
  afterEach(() => jest.restoreAllMocks());

  it('takes a client id that looks like one and makes a new one otherwise', () => {
    expect(requestIdFrom('ios-1a2b3c4d')).toBe('ios-1a2b3c4d');
    for (const junk of [undefined, '', 'short', 'с пробелом и текстом', 'a'.repeat(65), '<script>alert(1)</script>']) {
      const id = requestIdFrom(junk);
      expect(id).not.toBe(junk);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it('puts the id on every line written inside the context, however deep in promises', async () => {
    const write = jest.spyOn(winstonLogger, 'info').mockImplementation(() => winstonLogger);
    const logger = createLogger('TEST');

    await runWithRequestContext({ requestId: 'req-12345678' }, async () => {
      await new Promise(resolve => setTimeout(resolve, 1));
      logger.info('inside');
    });
    logger.info('outside');

    expect(write).toHaveBeenNthCalledWith(1, 'inside', expect.objectContaining({ requestId: 'req-12345678' }));
    expect((write.mock.calls[1] as unknown[])[1]).not.toHaveProperty('requestId');
  });

  describe('over HTTP', () => {
    let base: string;
    let close: () => Promise<void>;
    const lines: Array<Record<string, unknown>> = [];

    beforeAll(async () => {
      const app = express();
      app.use(requestIdMiddleware);
      app.get('/ok', (_req, res) => {
        res.json({ success: true });
      });
      app.get('/refused', (_req, _res, next) => next(new ValidationError('Сумма не та', 'amount')));
      app.get('/crash', async (_req, _res, next) => {
        await Promise.resolve();
        next(new Error('boom'));
      });
      app.use(errorHandler);
      const server = app.listen(0, '127.0.0.1');
      await new Promise(resolve => server.once('listening', resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      close = () => new Promise(resolve => server.close(() => resolve()));
    });
    afterAll(() => close());

    beforeEach(() => {
      lines.length = 0;
      jest.spyOn(winstonLogger, 'error').mockImplementation(((_message: string, meta: Record<string, unknown>) => {
        lines.push(meta);
        return winstonLogger;
      }) as never);
    });

    it('answers with the id in the header and leaves a success body as it was', async () => {
      const res = await fetch(`${base}/ok`);
      expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
      expect(await res.json()).toEqual({ success: true });
    });

    it('keeps the client id on a refusal and leaves its body as it was', async () => {
      const res = await fetch(`${base}/refused`, { headers: { 'X-Request-Id': 'ios-abcdef12' } });
      expect(res.status).toBe(400);
      expect(res.headers.get('x-request-id')).toBe('ios-abcdef12');
      expect(await res.json()).not.toHaveProperty('requestId');
    });

    it('writes the same id on the error line as in the answer', async () => {
      const res = await fetch(`${base}/crash`);
      expect(res.status).toBe(500);
      expect(lines).toEqual([expect.objectContaining({ requestId: res.headers.get('x-request-id'), error: 'boom' })]);
    });
  });
});
