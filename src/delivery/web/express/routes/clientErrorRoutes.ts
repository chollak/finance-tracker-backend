import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { createLogger, LogCategory } from '../../../../shared/infrastructure/logging';
import { requireAuth } from '../middleware/authMiddleware';

const logger = createLogger(LogCategory.CLIENT);

/** Reports one signed-in client may send in REPORT_WINDOW_MS: a loop of errors on a phone is not a flood here. */
export const CLIENT_ERROR_REPORTS_PER_WINDOW = 30;
const REPORT_WINDOW_MS = 15 * 60 * 1000;
const MAX_MESSAGE = 300;
const MAX_STACK = 4000;

const PLATFORMS = ['webapp', 'ios'] as const;
const KINDS = ['render', 'error', 'rejection'] as const;

export interface ClientErrorReport {
  platform: (typeof PLATFORMS)[number];
  kind: (typeof KINDS)[number];
  name: string;
  message: string;
  stack?: string;
  /** The screen's path, without its query. */
  path?: string;
  appVersion?: string;
}

/** Text without the addresses in it: a stack names the bundle by its full URL, and that names the server (#704). */
function withoutOrigins(text: string): string {
  return text.replace(/\b(?:https?|capacitor|file):\/\/[^/\s)]+/g, '');
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() ? withoutOrigins(value.trim()).slice(0, max) : undefined;
}

/** The report a client sent, or null when it is not one. Exported for its test. */
export function clientErrorReport(body: unknown): ClientErrorReport | null {
  if (!body || typeof body !== 'object') return null;
  const raw = body as Record<string, unknown>;
  const platform = PLATFORMS.find(candidate => candidate === raw.platform);
  const kind = KINDS.find(candidate => candidate === raw.kind);
  const message = text(raw.message, MAX_MESSAGE);
  if (!platform || !kind || !message) return null;
  const name = typeof raw.name === 'string' && /^[A-Za-z][\w.]{0,59}$/.test(raw.name) ? raw.name : 'Error';
  const path = typeof raw.path === 'string' && /^\/[\w\-/.]{0,99}$/.test(raw.path) ? raw.path : undefined;
  const appVersion = typeof raw.appVersion === 'string' && /^[\w.\-+]{1,40}$/.test(raw.appVersion) ? raw.appVersion : undefined;
  return { platform, kind, name, message, stack: text(raw.stack, MAX_STACK), path, appVersion };
}

/**
 * `POST /api/client-errors` (#704): an error the Mini App (and later the iOS app) caught — a screen that fell, an
 * uncaught error or rejection. Written as an `error` line of category CLIENT, so it goes where the server's own errors
 * go: the journal, the alert to the admins, the error tracker and Better Stack Logs — one pipeline, one DSN on the
 * server, no key in the clients. Signed-in users only, at most CLIENT_ERROR_REPORTS_PER_WINDOW per 15 minutes each.
 *
 * What is kept: the platform, the kind, the error's name, its message and stack cut short, without addresses, the
 * screen's path and the app's version. The line's text names the platform and the kind, so the alerts group by them.
 */
export function createClientErrorRoutes(): Router {
  const router = Router();
  const limiter = rateLimit({
    windowMs: REPORT_WINDOW_MS,
    max: CLIENT_ERROR_REPORTS_PER_WINDOW,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: req => String(req.telegramUser?.id ?? 'unknown'),
    handler: (_req, res) => {
      res.status(429).json({ success: false, error: 'Too many error reports', code: 'RATE_LIMIT_EXCEEDED' });
    },
  });

  router.post('/', requireAuth, limiter, (req, res) => {
    const report = clientErrorReport(req.body);
    if (!report) {
      res.status(400).json({ success: false, error: 'Not an error report', code: 'VALIDATION_ERROR' });
      return;
    }
    const error = new Error(report.message);
    error.name = report.name;
    error.stack = report.stack ? `${report.name}: ${report.message}\n${report.stack}` : `${report.name}: ${report.message}`;
    logger.error(`Client error: ${report.platform} ${report.kind}`, error, {
      platform: report.platform,
      kind: report.kind,
      path: report.path,
      appVersion: report.appVersion,
    });
    res.status(202).json({ success: true });
  });

  return router;
}
