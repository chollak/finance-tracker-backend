import { Request, Response, Router } from 'express';
import { handleControllerError, handleControllerSuccess } from '../../../shared/infrastructure/utils/controllerHelpers';
import { createCurrentUserMiddleware, currentUserId } from '../../../delivery/web/express/middleware/currentUserMiddleware';
import { standardRateLimiter } from '../../../delivery/web/express/middleware/rateLimitMiddleware';
import { UserModule } from '../../user/userModule';
import { GetSyncChangesUseCase } from '../application/getSyncChanges';
import { asyncHandler } from '../../../shared/infrastructure/utils/asyncHandler';

/**
 * `GET /api/sync?since=&epoch=&limit=` — the changes of the iOS app's copy (#480, ios-offline-sync.md, «Маршрут»). The
 * user comes from the sign-in — the session of the iOS app (#454), initData, `X-Dev-User-Id` outside production — never
 * from the Shortcut's token (#464).
 */
export function createSyncRoutes(useCase: GetSyncChangesUseCase, userModule: UserModule): Router {
  const router = Router();
  router.use(standardRateLimiter);
  router.use(...createCurrentUserMiddleware(userModule));
  router.get('/', asyncHandler(async (req: Request, res: Response) => {
    try {
      const result = await useCase.execute({ userId: currentUserId(req), query: req.query });
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  }));
  return router;
}
