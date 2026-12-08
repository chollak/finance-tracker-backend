import { RequestHandler } from 'express';
import { AppConfig } from '../../../../shared/infrastructure/config/appConfig';
import { asyncHandler } from '../../../../shared/infrastructure/utils/asyncHandler';
import type { TelegramBotRuntimeStatus } from '../../../messaging/telegram/telegramBot';

/** How long the database may take to answer `SELECT 1` before the check counts it as failed (#830). */
export const DATABASE_CHECK_TIMEOUT_MS = 2000;

/** Whether the database answers; `undefined` when the server was built without a check (the tests of other routes). */
async function databaseState(check: (() => Promise<unknown>) | undefined, timeoutMs: number): Promise<'ok' | 'failed' | undefined> {
  if (!check) return undefined;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('database check timed out')), timeoutMs);
  });
  try {
    await Promise.race([check(), timeout]);
    return 'ok';
  } catch {
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `GET /api/health` (FT-154, #830): 503 when the bot's polling failed for good or the database does not answer
 * `SELECT 1` within 2 s, so a check that reads only the status code — the Better Stack monitor of the public address,
 * the pulse, a deploy — sees it; 200 while the bot starts, retries a 409, runs or is switched off. Nothing about the
 * people or their records. The webapp's offline mode reads this route only to know whether the server answers — its
 * own JSON 503 counts as an answer there.
 */
export function createHealthHandler(
  getBotStatus: () => TelegramBotRuntimeStatus,
  checkDatabase?: () => Promise<unknown>,
  databaseTimeoutMs: number = DATABASE_CHECK_TIMEOUT_MS
): RequestHandler {
  return asyncHandler(async (_req, res) => {
    const telegramBot = getBotStatus();
    const database = await databaseState(checkDatabase, databaseTimeoutMs);
    const healthy = telegramBot.state !== 'failed' && database !== 'failed';

    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'healthy' : 'unhealthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      version: process.env.npm_package_version || '1.0.0',
      environment: AppConfig.NODE_ENV,
      ...(database ? { database } : {}),
      telegramBot,
    });
  });
}
