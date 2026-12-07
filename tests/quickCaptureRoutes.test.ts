import express, { Express } from 'express';
import http from 'http';

import {
  errorHandler,
  notFoundHandler,
  requestLogger,
  corsHeaders,
  securityHeaders,
} from '../src/delivery/web/express/middleware/errorMiddleware';
import { UserModule } from '../src/modules/user/userModule';
import { createQuickCaptureRouter } from '../src/modules/quickCapture/presentation/controllers/quickCaptureController';
import { QuickCaptureService } from '../src/modules/quickCapture/application/quickCaptureService';
import { QuickCaptureResult } from '../src/modules/quickCapture/domain/quickCaptureTypes';
import { ExternalServiceError } from '../src/shared/domain/errors/AppError';
import { listenOnLoopback } from './helpers/testServer';

/**
 * Route-contract tests for POST /api/quick-capture.
 *
 * SCOPE NOTE: same approach as tests/apiRoutes.test.ts — rather than stubbing every module
 * `buildServer()` needs, this assembles a minimal app from the *real* middleware chain and the
 * *real* router factory, in the same order buildServer uses (requestLogger -> securityHeaders ->
 * corsHeaders -> json/urlencoded -> routes -> notFoundHandler -> errorHandler), with only
 * QuickCaptureService mocked. The mount path mirrors buildServer's `/quick-capture` under the
 * `/api` prefix that src/index.ts applies, so the asserted URL is the real public one.
 */

const SAVED_RESULT: QuickCaptureResult = {
  status: 'saved',
  text: 'такси 18к',
  source: 'miniapp',
  transactions: [{
    id: 'tx-1',
    amount: 18000,
    type: 'expense',
    semanticType: 'expense',
    category: 'transport',
    description: 'такси',
    merchant: 'такси',
    date: '2026-09-02',
    confidence: 1,
    needsReview: false,
    countsAsRealExpense: true,
  }],
  debts: [],
  ack: {
    title: 'Записал',
    summary: 'Такси · 18 000 сум · Транспорт',
    details: 'Сегодня',
    actions: ['edit', 'delete'],
  },
  review: { reasons: [] },
};

function buildTestApp() {
  const router = express.Router();

  router.use(requestLogger);
  router.use(securityHeaders);
  router.use(corsHeaders);
  router.use(express.json({ limit: '10mb' }));
  router.use(express.urlencoded({ extended: true, limit: '10mb' }));

  const quickCaptureService = { capture: jest.fn(), capturePayment: jest.fn() } as unknown as QuickCaptureService;
  // Each Telegram id is its own user id here: the tests read the id the capture was asked for
  const userModule = {
    getGetOrCreateUserUseCase: () => ({ execute: async ({ telegramId }: { telegramId: string }) => ({ id: telegramId }) }),
  } as unknown as UserModule;
  router.use('/quick-capture', createQuickCaptureRouter(quickCaptureService, userModule));

  router.use('*', notFoundHandler);
  router.use(errorHandler);

  const app: Express = express();
  app.use('/api', router);

  return { app, quickCaptureService };
}

describe('POST /api/quick-capture', () => {
  let server: http.Server;
  let baseUrl: string;
  let mocks: ReturnType<typeof buildTestApp>;

  // Signed in as Telegram user 555111 through the local dev header (non-production only)
  const SIGNED_IN = { 'X-Dev-User-Id': '555111' };

  function post(body: unknown, headers: Record<string, string> = {}) {
    return fetch(`${baseUrl}/api/quick-capture`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  }

  beforeEach(async () => {
    // aiRateLimiter is a single module-level instance shared by every test in this file (20 req /
    // 15 min per IP); the test server starts it with empty counters, so test count never turns into 429s.
    mocks = buildTestApp();
    ({ server, baseUrl } = await listenOnLoopback(mocks.app));
  });

  afterEach((done) => {
    server.close(done);
  });

  describe('validation', () => {
    it('returns 400 when text is missing', async () => {
      const res = await post({ userId: '555111' }, SIGNED_IN);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'Text is required and cannot be empty',
      });
      expect(mocks.quickCaptureService.capture).not.toHaveBeenCalled();
    });

    it('returns 400 when text is blank', async () => {
      const res = await post({ userId: '555111', text: '   ' }, SIGNED_IN);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(mocks.quickCaptureService.capture).not.toHaveBeenCalled();
    });

    it('returns 400 when text exceeds the 2000 character limit', async () => {
      const res = await post({ userId: '555111', text: 'a'.repeat(2001) }, SIGNED_IN);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'Text is too long (maximum 2000 characters)',
      });
      expect(mocks.quickCaptureService.capture).not.toHaveBeenCalled();
    });

    it('returns 400 for an unknown source', async () => {
      const res = await post({ userId: '555111', text: 'такси 18к', source: 'smoke_signal' }, SIGNED_IN);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'Source must be one of: telegram, miniapp, ios_shortcut',
      });
      expect(mocks.quickCaptureService.capture).not.toHaveBeenCalled();
    });
  });

  describe('auth', () => {
    it('rejects a request with no auth header (401)', async () => {
      const res = await post({ userId: '555111', text: 'такси 18к' });

      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body).toMatchObject({ success: false, code: 'MISSING_AUTH_HEADER' });
      expect(mocks.quickCaptureService.capture).not.toHaveBeenCalled();
    });

    it('rejects a guest id with no auth header (401)', async () => {
      const res = await post({ userId: 'guest_abc123', text: 'такси 18к', source: 'miniapp' });

      expect(res.status).toBe(401);
      expect(mocks.quickCaptureService.capture).not.toHaveBeenCalled();
    });

    it('captures for the signed-in user when the body has no userId', async () => {
      (mocks.quickCaptureService.capture as jest.Mock).mockResolvedValue(SAVED_RESULT);

      const res = await post({ text: 'такси 18к' }, SIGNED_IN);

      expect(res.status).toBe(200);
      expect(mocks.quickCaptureService.capture).toHaveBeenCalledWith(
        expect.objectContaining({ userId: '555111', text: 'такси 18к' })
      );
    });

    it('refuses a body userId naming another user (403)', async () => {
      const res = await post({ userId: '597843119', text: 'такси 18к' }, SIGNED_IN);

      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body).toMatchObject({ success: false, code: 'ACCESS_DENIED' });
      expect(mocks.quickCaptureService.capture).not.toHaveBeenCalled();
    });

    it('leaves the Mini App path untouched when no shortcut header is sent', async () => {
      (mocks.quickCaptureService.capture as jest.Mock).mockResolvedValue(SAVED_RESULT);

      const res = await post(
        { userId: '555111', text: 'кофе 35000', source: 'miniapp' },
        { 'X-Dev-User-Id': '555111' }
      );

      expect(res.status).toBe(200);
      expect(mocks.quickCaptureService.capture).toHaveBeenCalledWith(
        expect.objectContaining({ userId: '555111', source: 'miniapp' })
      );
    });
  });

  // FT-075: direct capture for an iPhone Shortcut, which cannot produce initData. Production with a bound owner: FT-155,
  // tests/shortcutCaptureOwner.test.ts
  describe('ios shortcut capture outside production', () => {
    const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
    const ORIGINAL_TOKEN = process.env.SHORTCUT_CAPTURE_TOKEN;

    afterEach(() => {
      process.env.NODE_ENV = ORIGINAL_NODE_ENV;
      if (ORIGINAL_TOKEN === undefined) {
        delete process.env.SHORTCUT_CAPTURE_TOKEN;
      } else {
        process.env.SHORTCUT_CAPTURE_TOKEN = ORIGINAL_TOKEN;
      }
    });

    it('accepts a shortcut capture and forces source ios_shortcut with the header owner id', async () => {
      delete process.env.SHORTCUT_CAPTURE_TOKEN;
      (mocks.quickCaptureService.capture as jest.Mock).mockResolvedValue({
        ...SAVED_RESULT,
        source: 'ios_shortcut',
      });

      const res = await post({ text: 'такси 18к' }, { 'X-Shortcut-User-Id': '597843119' });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(mocks.quickCaptureService.capture).toHaveBeenCalledWith({
        text: 'такси 18к',
        userId: '597843119',
        source: 'ios_shortcut',
      });
    });

    it('lets the header owner id win over a body userId/source', async () => {
      delete process.env.SHORTCUT_CAPTURE_TOKEN;
      (mocks.quickCaptureService.capture as jest.Mock).mockResolvedValue(SAVED_RESULT);

      const res = await post(
        { text: 'такси 18к', userId: 'guest_someone_else', source: 'miniapp' },
        { 'X-Shortcut-User-Id': '597843119' }
      );

      expect(res.status).toBe(200);
      expect(mocks.quickCaptureService.capture).toHaveBeenCalledWith(
        expect.objectContaining({ userId: '597843119', source: 'ios_shortcut' })
      );
    });

    it('rejects the shortcut in production when it is not set up (403), instead of silently ignoring it', async () => {
      process.env.NODE_ENV = 'production';
      delete process.env.SHORTCUT_CAPTURE_TOKEN;

      const res = await post({ text: 'такси 18к' }, { 'X-Shortcut-User-Id': '597843119' });

      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body).toMatchObject({ success: false, code: 'SHORTCUT_CAPTURE_DISABLED' });
      expect(mocks.quickCaptureService.capture).not.toHaveBeenCalled();
    });

    it('rejects a missing token when SHORTCUT_CAPTURE_TOKEN is configured (401)', async () => {
      process.env.SHORTCUT_CAPTURE_TOKEN = 'test-token-value';

      const res = await post({ text: 'такси 18к' }, { 'X-Shortcut-User-Id': '597843119' });

      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body).toMatchObject({ success: false, code: 'INVALID_SHORTCUT_TOKEN' });
      expect(mocks.quickCaptureService.capture).not.toHaveBeenCalled();
    });

    it('rejects a wrong token when SHORTCUT_CAPTURE_TOKEN is configured (401)', async () => {
      process.env.SHORTCUT_CAPTURE_TOKEN = 'test-token-value';

      const res = await post(
        { text: 'такси 18к' },
        { 'X-Shortcut-User-Id': '597843119', 'X-Shortcut-Capture-Token': 'wrong-token' }
      );

      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body).toMatchObject({ success: false, code: 'INVALID_SHORTCUT_TOKEN' });
      expect(mocks.quickCaptureService.capture).not.toHaveBeenCalled();
    });

    it('accepts the matching token when SHORTCUT_CAPTURE_TOKEN is configured', async () => {
      process.env.SHORTCUT_CAPTURE_TOKEN = 'test-token-value';
      (mocks.quickCaptureService.capture as jest.Mock).mockResolvedValue({
        ...SAVED_RESULT,
        source: 'ios_shortcut',
      });

      const res = await post(
        { text: 'такси 18к' },
        { 'X-Shortcut-User-Id': '597843119', 'X-Shortcut-Capture-Token': 'test-token-value' }
      );

      expect(res.status).toBe(200);
      expect(mocks.quickCaptureService.capture).toHaveBeenCalledWith(
        expect.objectContaining({ userId: '597843119', source: 'ios_shortcut' })
      );
    });

    it('falls back to the normal auth path when the shortcut header is blank', async () => {
      delete process.env.SHORTCUT_CAPTURE_TOKEN;

      const res = await post({ text: 'такси 18к', userId: '555111' }, { 'X-Shortcut-User-Id': '  ' });

      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body).toMatchObject({ success: false, code: 'MISSING_AUTH_HEADER' });
      expect(mocks.quickCaptureService.capture).not.toHaveBeenCalled();
    });

    it('still requires text for a shortcut capture', async () => {
      delete process.env.SHORTCUT_CAPTURE_TOKEN;

      const res = await post({}, { 'X-Shortcut-User-Id': '597843119' });

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(mocks.quickCaptureService.capture).not.toHaveBeenCalled();
    });
  });

  describe('successful capture', () => {
    it('passes the signed-in user’s capture to the service and returns the result payload', async () => {
      (mocks.quickCaptureService.capture as jest.Mock).mockResolvedValue(SAVED_RESULT);

      const res = await post({ userId: '555111', text: 'такси 18к', source: 'miniapp' }, SIGNED_IN);

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data).toEqual(SAVED_RESULT);
      expect(mocks.quickCaptureService.capture).toHaveBeenCalledWith({
        text: 'такси 18к',
        userId: '555111',
        source: 'miniapp',
      });
    });

    it('passes a clientId through and refuses a malformed one (FT-106)', async () => {
      (mocks.quickCaptureService.capture as jest.Mock).mockResolvedValue(SAVED_RESULT);

      const ok = await post({ userId: '555111', text: 'такси 18к', clientId: '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b' }, SIGNED_IN);
      expect(ok.status).toBe(200);
      expect(mocks.quickCaptureService.capture).toHaveBeenCalledWith(expect.objectContaining({
        clientId: '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b',
      }));

      for (const clientId of ['a:1', '', 'x'.repeat(65), 42]) {
        const bad = await post({ userId: '555111', text: 'такси 18к', clientId }, SIGNED_IN);
        expect(bad.status).toBe(400);
      }
      expect(mocks.quickCaptureService.capture).toHaveBeenCalledTimes(1);
    });

    it('passes the time of input through and refuses a malformed one (FT-175)', async () => {
      (mocks.quickCaptureService.capture as jest.Mock).mockResolvedValue(SAVED_RESULT);

      const ok = await post({ userId: '555111', text: 'такси 18к', capturedAt: '2026-10-27T09:15:00+05:00' }, SIGNED_IN);
      expect(ok.status).toBe(200);
      expect((mocks.quickCaptureService.capture as jest.Mock).mock.calls[0][0].capturedAt).toEqual(new Date('2026-10-27T04:15:00Z'));

      // null is no time, as an absent field
      const none = await post({ userId: '555111', text: 'такси 18к', capturedAt: null }, SIGNED_IN);
      expect(none.status).toBe(200);
      expect((mocks.quickCaptureService.capture as jest.Mock).mock.calls[1][0]).not.toHaveProperty('capturedAt');

      for (const capturedAt of ['2026-10-27T09:15:00', '2026-10-27', 'вчера', '', 1761542100000]) {
        const bad = await post({ userId: '555111', text: 'такси 18к', capturedAt }, SIGNED_IN);
        expect(bad.status).toBe(400);
        expect((await bad.json()).error).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringMatching(/^capturedAt must be/) });
      }
      expect(mocks.quickCaptureService.capture).toHaveBeenCalledTimes(2);
    });

    it('answers 400 when the service refuses the time of input (FT-175)', async () => {
      const { ErrorFactory } = jest.requireActual('../src/shared/domain/errors/AppError');
      (mocks.quickCaptureService.capture as jest.Mock)
        .mockRejectedValue(ErrorFactory.validation('capturedAt is older than 30 days', 'capturedAt'));

      const res = await post({ userId: '555111', text: 'такси 18к', capturedAt: '2026-08-01T09:15:00+05:00' }, SIGNED_IN);

      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatchObject({ code: 'VALIDATION_ERROR', message: 'capturedAt is older than 30 days' });
    });

    it('accepts a capture without a source', async () => {
      (mocks.quickCaptureService.capture as jest.Mock).mockResolvedValue({
        ...SAVED_RESULT,
        source: undefined,
      });

      const res = await post({ userId: '555111', text: 'кофе 35000', userName: 'Shukur' }, SIGNED_IN);

      expect(res.status).toBe(200);
      expect(mocks.quickCaptureService.capture).toHaveBeenCalledWith({
        text: 'кофе 35000',
        userId: '555111',
        source: undefined,
      });
    });

    it('maps a service failure to a 500 instead of leaking the error', async () => {
      (mocks.quickCaptureService.capture as jest.Mock).mockRejectedValue(new Error('parser exploded'));

      const res = await post({ userId: '555111', text: 'такси 18к' }, SIGNED_IN);

      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toMatchObject({ code: 'INTERNAL_ERROR' });
      expect(JSON.stringify(body)).not.toContain('parser exploded');
    });

    /**
     * #302: a failed OpenAI call is an `ExternalServiceError` that keeps the SDK's text in `context.originalError` — a
     * timeout, a quota, on a 401 OpenAI's own message with the key masked. The answer is the status, the code and one
     * text for any cause; the cause stays in the log. 502, so the phone's queue sends the same `clientId` again.
     */
    describe('a failed OpenAI call (#302)', () => {
      const SDK_TEXT = '401 Incorrect API key provided: sk-proj-********abcd. You can find your API key at platform.openai.com';
      const failure = () => new ExternalServiceError('OpenAI Chat', new Error(SDK_TEXT));

      async function expectPlain502(res: Response) {
        expect(res.status).toBe(502);
        const body = await res.json();
        expect(body).toEqual({
          success: false,
          error: {
            code: 'EXTERNAL_SERVICE_ERROR',
            message: 'External service is unavailable, try again later',
            timestamp: expect.any(String),
          },
        });
        expect(JSON.stringify(body)).not.toMatch(/OpenAI|API key|sk-|originalError/);
      }

      it('a phrase answers 502 with the code and a general text, nothing of the SDK error', async () => {
        (mocks.quickCaptureService.capture as jest.Mock).mockRejectedValue(failure());

        await expectPlain502(await post({ userId: '555111', text: 'такси 18к' }, SIGNED_IN));
      });

      it('a payment answers the same', async () => {
        (mocks.quickCaptureService.capturePayment as jest.Mock).mockRejectedValue(failure());

        const res = await fetch(`${baseUrl}/api/quick-capture/payment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...SIGNED_IN },
          body: JSON.stringify({ userId: '555111', amount: '25000', currency: 'UZS', merchant: 'KORZINKA 24', clientId: 'pay-302' }),
        });

        await expectPlain502(res);
      });
    });
  });
});
