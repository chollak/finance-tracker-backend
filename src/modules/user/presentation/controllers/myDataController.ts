import { Request, Response, Router } from 'express';
import { UserModule } from '../../userModule';
import { DeleteMyDataUseCase } from '../../application/deleteMyData';
import { handleControllerError, handleControllerSuccess } from '../../../../shared/infrastructure/utils/controllerHelpers';
import {
  createCurrentUserMiddleware,
  currentTelegramId,
  currentUserId,
} from '../../../../delivery/web/express/middleware/currentUserMiddleware';
import { standardRateLimiter } from '../../../../delivery/web/express/middleware/rateLimitMiddleware';
import { asyncHandler } from '../../../../shared/infrastructure/utils/asyncHandler';

/**
 * DELETE /api/me/data (#773): the signed-in person deletes everything the app keeps of them. The Mini App asks first;
 * the user comes from authentication only. Answers `{deletedRows}`; their next request starts them as a new user.
 */
export function createMyDataRoutes(userModule: UserModule, deleteMyData: DeleteMyDataUseCase): Router {
  const router = Router();
  router.use(standardRateLimiter);
  router.use(...createCurrentUserMiddleware(userModule));
  router.delete('/data', asyncHandler(async (req: Request, res: Response) => {
    try {
      const result = await deleteMyData.execute({ userId: currentUserId(req), telegramId: currentTelegramId(req) });
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  }));
  return router;
}
