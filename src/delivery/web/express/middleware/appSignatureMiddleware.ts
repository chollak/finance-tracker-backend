import { NextFunction, Request, RequestHandler, Response } from 'express';
import { parseAppSignatureExpiry } from '../../../../modules/user/domain/appSignature';
import { createLogger, LogCategory } from '../../../../shared/infrastructure/logging';

const logger = createLogger(LogCategory.AUTH);

/** When the iOS app's signature expires, ISO 8601 (#450): sent with every request that carries the app's token. */
export const APP_SIGNATURE_HEADER = 'x-app-signature-expires';

export type RememberAppSignature = (telegramId: string, expiresAt: Date) => Promise<void>;

/**
 * Keeps the signature date the iOS app sends (#450), for the token's owner only: the route's own sign-in sets
 * `req.appTokenOwner` once the token is accepted (`authMiddleware`), so the date is read after the answer, when that is
 * known. Mounted before the routes; the token signs in only on the capture routes and the ping (#464), so only those keep it.
 *
 * The record matters more than the date: a wrong date is ignored, not refused, and a failed write is logged — the
 * answer has already gone.
 */
export function createAppSignatureMiddleware(
  remember: RememberAppSignature,
  now: () => Date = () => new Date()
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const header = req.headers[APP_SIGNATURE_HEADER];
    if (header !== undefined) {
      res.once('finish', () => {
        const owner = req.appTokenOwner;
        if (!owner) return;
        const expiresAt = parseAppSignatureExpiry(header, now());
        if (!expiresAt) {
          logger.warn('App signature date ignored: not a date near today', { route: req.baseUrl });
          return;
        }
        remember(owner, expiresAt).catch(error => {
          logger.error('Failed to keep the app signature date', error instanceof Error ? error : undefined);
        });
      });
    }
    next();
  };
}
