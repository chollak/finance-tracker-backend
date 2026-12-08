/**
 * Current user for the routes added in milestone 10 (docs/pastel/money-model.md, «Что меняется в API»).
 *
 * The user comes only from authentication — Telegram initData, the session cookie of the browser and of the iOS app
 * (#454), `X-Dev-User-Id` outside production — never from the path, query or body; never the Shortcut's token (#464). The
 * Telegram id is resolved to the internal UUID, creating the user on first contact, and stored in `req.currentUserId`.
 */

import { NextFunction, Request, RequestHandler, Response } from 'express';
import { UserModule } from '../../../../modules/user/userModule';
import { ErrorFactory } from '../../../../shared/domain/errors/AppError';
import { handleControllerError } from '../../../../shared/infrastructure/utils/controllerHelpers';
import { requireAuth } from './authMiddleware';
import { asyncHandler } from '../../../../shared/infrastructure/utils/asyncHandler';

declare global {
  namespace Express {
    interface Request {
      /** Internal user id (UUID) of the authenticated user; set by createCurrentUserMiddleware. */
      currentUserId?: string;
    }
  }
}

export function createCurrentUserMiddleware(userModule: UserModule): RequestHandler[] {
  return [requireAuth, createResolveCurrentUserMiddleware(userModule)];
}

/**
 * The resolving half of createCurrentUserMiddleware, for a route that checks something between signing in and
 * resolving: the legacy routes refuse a userId naming someone else first (`verifyOwnership`, FT-162), so a refused
 * request resolves no one. Behind requireAuth.
 */
export function createResolveCurrentUserMiddleware(userModule: UserModule): RequestHandler {
  return asyncHandler(async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const telegramUser = req.telegramUser;
      if (!telegramUser) {
        throw ErrorFactory.authorization('Authentication required');
      }
      const user = await userModule.getGetOrCreateUserUseCase().execute({
        telegramId: String(telegramUser.id),
        userName: telegramUser.username,
        firstName: telegramUser.first_name,
        lastName: telegramUser.last_name,
        languageCode: telegramUser.language_code,
      });
      req.currentUserId = user.id;
      next();
    } catch (error) {
      handleControllerError(error, res);
    }
  });
}

/** The authenticated user's id; only valid behind createCurrentUserMiddleware. */
export function currentUserId(req: Request): string {
  if (!req.currentUserId) {
    throw ErrorFactory.authorization('Authentication required');
  }
  return req.currentUserId;
}

/**
 * The Telegram id the request is signed in as — also the id of the user's private chat with the bot (FT-126: the
 * export goes there). Only valid behind createCurrentUserMiddleware.
 */
export function currentTelegramId(req: Request): string {
  if (!req.telegramUser) {
    throw ErrorFactory.authorization('Authentication required');
  }
  return String(req.telegramUser.id);
}
