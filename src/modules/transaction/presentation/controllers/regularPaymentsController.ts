import { Request, Response, Router } from 'express';
import { handleControllerError, handleControllerSuccess } from '../../../../shared/infrastructure/utils/controllerHelpers';
import { standardRateLimiter } from '../../../../delivery/web/express/middleware/rateLimitMiddleware';
import { createCurrentUserMiddleware, currentUserId } from '../../../../delivery/web/express/middleware/currentUserMiddleware';
import { UserModule } from '../../../user/userModule';
import { GetSoonPaymentsUseCase } from '../../application/getSoonPayments';
import { asyncHandler } from '../../../../shared/infrastructure/utils/asyncHandler';

/** GET /api/regular-payments/soon → {asOf, items} (#789): the regular payments of the next days. The user comes from authentication only. */
export function createRegularPaymentsRoutes(soon: GetSoonPaymentsUseCase, userModule: UserModule): Router {
  const router = Router();
  // The general limit, as every other route of the signed-in user has (#831: the only router without it)
  router.use(standardRateLimiter);
  router.use(...createCurrentUserMiddleware(userModule));
  router.get('/soon', asyncHandler(async (req: Request, res: Response): Promise<void> => {
    try {
      const result = await soon.execute(currentUserId(req));
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  }));
  return router;
}
