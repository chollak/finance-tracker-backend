import { Request, Response, Router } from 'express';
import { handleControllerError, handleControllerSuccess, requestBody } from '../../../../shared/infrastructure/utils/controllerHelpers';
import { createCurrentUserMiddleware, currentUserId } from '../../../../delivery/web/express/middleware/currentUserMiddleware';
import { aiRateLimiter, standardRateLimiter } from '../../../../delivery/web/express/middleware/rateLimitMiddleware';
import { UserModule } from '../../../user/userModule';
import { AskKapelkaUseCase } from '../../application/askKapelka';
import { parseAssistantAction } from '../../application/assistantCommands';
import { ErrorFactory } from '../../../../shared/domain/errors/AppError';
import { asyncHandler } from '../../../../shared/infrastructure/utils/asyncHandler';

/**
 * POST /api/ask {question} → {answer, asOf, done?, confirm?, choices?} (roadmap №9, #896): a question or a command
 * over past records. POST /api/ask/apply {action} makes an action of a reply — confirmed, chosen or undone — without
 * the AI. The user comes from authentication only.
 */
export function createAskRoutes(ask: AskKapelkaUseCase, userModule: UserModule): Router {
  const router = Router();
  router.post('/apply', standardRateLimiter, ...createCurrentUserMiddleware(userModule), asyncHandler(async (req: Request, res: Response): Promise<void> => {
    try {
      const action = parseAssistantAction(requestBody(req).action);
      if (!action) return handleControllerError(ErrorFactory.validation('action is not one the assistant gave', 'action'), res);
      const result = await ask.apply({ userId: currentUserId(req), action });
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  }));
  router.use(aiRateLimiter);
  router.use(...createCurrentUserMiddleware(userModule));
  router.post('/', asyncHandler(async (req: Request, res: Response): Promise<void> => {
    try {
      const result = await ask.execute({ userId: currentUserId(req), question: requestBody(req).question });
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  }));
  return router;
}
