import express from 'express';
import { errorHandler } from '../src/delivery/web/express/middleware/errorMiddleware';
import { asyncHandler } from '../src/shared/infrastructure/utils/asyncHandler';
import { listenOnLoopback, LoopbackServer } from './helpers/testServer';

/**
 * #839: Express 4 does not wait for the promise of an async handler. A throw after its first `await` was an unhandled
 * rejection — and `src/index.ts` ends the process on one. Through `asyncHandler` it goes to `next`: a 500 from
 * `errorHandler`, and the process lives on.
 */
describe('async routes (#839)', () => {
  let server: LoopbackServer;
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);

  beforeAll(async () => {
    process.on('unhandledRejection', onUnhandled);
    const app = express();
    app.get('/late-throw', asyncHandler(async () => {
      await Promise.resolve();
      throw new Error('boom after await');
    }));
    app.get('/ok', asyncHandler(async (_req, res) => {
      await Promise.resolve();
      res.json({ success: true });
    }));
    app.use(errorHandler);
    server = await listenOnLoopback(app);
  });

  afterAll(async () => {
    process.off('unhandledRejection', onUnhandled);
    await server.close();
  });

  it('a throw after await is a 500 answer, not an unhandled rejection', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await fetch(`${server.baseUrl}/late-throw`);

    expect(res.status).toBe(500);
    await new Promise(resolve => setImmediate(resolve));
    expect(unhandled).toEqual([]);
  });

  it('an answer the handler gives goes as it is', async () => {
    const res = await fetch(`${server.baseUrl}/ok`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
  });
});
