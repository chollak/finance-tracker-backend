import { Request, Response, Router } from 'express';
import { handleControllerError, handleControllerSuccess } from '../../../shared/infrastructure/utils/controllerHelpers';
import {
  createCurrentUserMiddleware,
  currentUserId,
} from '../../../delivery/web/express/middleware/currentUserMiddleware';
import { standardRateLimiter } from '../../../delivery/web/express/middleware/rateLimitMiddleware';
import { UserModule } from '../../user/userModule';
import { MerchantRuleBook } from '../application/merchantRules';

/** GET/PUT /api/merchant-rules, DELETE /api/merchant-rules/:merchantKey (roadmap №4). */
export function createMerchantRuleRoutes(rules: MerchantRuleBook, userModule: UserModule): Router {
  const router = Router();
  router.use(standardRateLimiter);
  router.use(...createCurrentUserMiddleware(userModule));
  router.get('/', async (req: Request, res: Response) => {
    try {
      const result = await rules.list(currentUserId(req));
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  });
  router.put('/', async (req: Request, res: Response) => {
    try {
      const result = await rules.put(currentUserId(req), req.body ?? {});
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  });
  router.delete('/:merchantKey', async (req: Request, res: Response) => {
    try {
      const result = await rules.remove(currentUserId(req), String(req.params.merchantKey));
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  });
  return router;
}
