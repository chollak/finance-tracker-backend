import { Request, Response, Router } from 'express';
import { handleControllerError, handleControllerSuccess } from '../../../../shared/infrastructure/utils/controllerHelpers';
import { createCurrentUserMiddleware, currentUserId } from '../../../../delivery/web/express/middleware/currentUserMiddleware';
import { aiRateLimiter } from '../../../../delivery/web/express/middleware/rateLimitMiddleware';
import { UserModule } from '../../../user/userModule';
import { AskKapelkaUseCase } from '../../application/askKapelka';

/** POST /api/ask {question} → {answer, asOf} (roadmap №9). The user comes from authentication only. */
export function createAskRoutes(ask: AskKapelkaUseCase, userModule: UserModule): Router {
  const router = Router();
  router.use(aiRateLimiter);
  router.use(...createCurrentUserMiddleware(userModule));
  router.post('/', async (req: Request, res: Response): Promise<void> => {
    try {
      const result = await ask.execute({ userId: currentUserId(req), question: req.body?.question });
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  });
  return router;
}
