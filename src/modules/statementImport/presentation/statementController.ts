import express, { Request, Response, Router } from 'express';
import { ValidationError } from '../../../shared/domain/errors/AppError';
import { handleControllerError, handleControllerSuccess } from '../../../shared/infrastructure/utils/controllerHelpers';
import { requireAuth } from '../../../delivery/web/express/middleware/authMiddleware';
import { standardRateLimiter } from '../../../delivery/web/express/middleware/rateLimitMiddleware';
import { ParseStatementUseCase } from '../application/parseStatement';
import { StatementImportModule } from '../statementImportModule';
import { UserModule } from '../../user/userModule';
import { createReviewHandlers } from './statementReviewController';

/**
 * The largest statement file the server reads (#624): a year of a card is well under a megabyte. Only this route reads
 * such a body; the API's JSON limit (100 KB, #272) stays as it is.
 */
export const STATEMENT_BODY_LIMIT_BYTES = 5 * 1024 * 1024;

/** The body is the file itself, as a client sends a picked file: bytes, or the xlsx type. */
export const STATEMENT_CONTENT_TYPES = [
  'application/octet-stream',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];

export class StatementController {
  constructor(private parse: ParseStatementUseCase) {}

  /** POST /api/statements/parse: the operations of the file and the rows it could not read; nothing is written. */
  parseFile = (req: Request, res: Response): void => {
    try {
      if (!Buffer.isBuffer(req.body)) {
        handleControllerError(new ValidationError('The body must be the statement file (application/octet-stream or xlsx)', 'body'), res);
        return;
      }
      const result = this.parse.execute({ bytes: req.body });
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  };
}

/**
 * Mounted at /api/statements. Signed in as on every other route of the user — initData, the session of the browser or
 * of the iOS app; the Shortcut's token signs in nowhere but quick capture (#464). Sign-in comes before the body: a
 * stranger's 5 MB are not read. The user is not resolved: parsing touches no table, so the database stays as it was.
 */
export function createStatementRoutes(module: StatementImportModule, userModule?: UserModule): Router {
  const controller = new StatementController(module.getParseStatementUseCase());
  const router = Router();
  router.use(standardRateLimiter);
  router.post(
    '/parse',
    requireAuth,
    express.raw({ type: STATEMENT_CONTENT_TYPES, limit: STATEMENT_BODY_LIMIT_BYTES }),
    controller.parseFile,
  );
  // The review (#625) resolves the user: it reads their accounts and records
  const review = module.getReviewStatementUseCase();
  if (review && userModule) router.post('/review', ...createReviewHandlers(review, userModule));
  return router;
}
