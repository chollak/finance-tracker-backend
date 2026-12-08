import { Request, Response, Router } from 'express';
import { handleControllerError, handleControllerSuccess } from '../../../shared/infrastructure/utils/controllerHelpers';
import {
  createCurrentUserMiddleware,
  currentUserId,
} from '../../../delivery/web/express/middleware/currentUserMiddleware';
import { standardRateLimiter } from '../../../delivery/web/express/middleware/rateLimitMiddleware';
import { UserModule } from '../../user/userModule';
import { SavingsGoalBook } from '../application/savingsGoals';
import { asyncHandler } from '../../../shared/infrastructure/utils/asyncHandler';

/** GET/POST /api/savings-goals, PATCH/DELETE /api/savings-goals/:id (roadmap №10). */
export function createSavingsGoalRoutes(goals: SavingsGoalBook, userModule: UserModule): Router {
  const router = Router();
  router.use(standardRateLimiter);
  router.use(...createCurrentUserMiddleware(userModule));
  router.get('/', asyncHandler(async (req: Request, res: Response) => {
    try {
      const result = await goals.list(currentUserId(req));
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  }));
  router.post('/', asyncHandler(async (req: Request, res: Response) => {
    try {
      const result = await goals.create(currentUserId(req), req.body ?? {});
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res, 201);
    } catch (error) {
      handleControllerError(error, res);
    }
  }));
  router.patch('/:id', asyncHandler(async (req: Request, res: Response) => {
    try {
      const result = await goals.update(currentUserId(req), String(req.params.id), req.body ?? {});
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  }));
  router.delete('/:id', asyncHandler(async (req: Request, res: Response) => {
    try {
      const result = await goals.remove(currentUserId(req), String(req.params.id));
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  }));
  return router;
}
