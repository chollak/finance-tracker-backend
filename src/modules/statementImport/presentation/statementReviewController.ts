import express, { Request, RequestHandler, Response } from 'express';
import { handleControllerError, handleControllerSuccess } from '../../../shared/infrastructure/utils/controllerHelpers';
import { requireAuth } from '../../../delivery/web/express/middleware/authMiddleware';
import { createResolveCurrentUserMiddleware, currentUserId } from '../../../delivery/web/express/middleware/currentUserMiddleware';
import { UserModule } from '../../user/userModule';
import { ReviewStatementUseCase } from '../application/reviewStatement';

/**
 * The largest review body (#625): the operations of the parsed files go back to the server, ~400 bytes each — a month
 * of two cards is about 100 KB, the API's JSON limit (#272). 2 MB holds the 5000 operations the review takes; the
 * server's JSON parser leaves this one path to the route (`expressServer.ts`).
 */
export const STATEMENT_REVIEW_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

/** The path the API's own JSON parser leaves to this route, as the router of the API sees it. */
export const STATEMENT_REVIEW_PATH = '/statements/review';

/** POST /api/statements/review: the groups of the statement's operations; nothing is written. */
export function createReviewHandlers(review: ReviewStatementUseCase, userModule: UserModule): RequestHandler[] {
  const handle = async (req: Request, res: Response): Promise<void> => {
    try {
      const result = await review.execute({ userId: currentUserId(req), body: req.body });
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  };
  // Signed in before the body is read: a stranger's 2 MB are not parsed
  return [
    requireAuth,
    express.json({ limit: STATEMENT_REVIEW_BODY_LIMIT_BYTES }),
    createResolveCurrentUserMiddleware(userModule),
    handle,
  ];
}
