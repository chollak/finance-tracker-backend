import express, { Request, Response, Router } from 'express';
import { ValidationError } from '../../../shared/domain/errors/AppError';
import { handleControllerError, handleControllerSuccess } from '../../../shared/infrastructure/utils/controllerHelpers';
import { requireAuth } from '../../../delivery/web/express/middleware/authMiddleware';
import { standardRateLimiter } from '../../../delivery/web/express/middleware/rateLimitMiddleware';
import { createResolveCurrentUserMiddleware, currentUserId } from '../../../delivery/web/express/middleware/currentUserMiddleware';
import { UserModule } from '../../user/userModule';
import { CommitStatementUseCase } from '../application/commitStatement';
import { ParseReceiptUseCase } from '../application/parseReceipt';
import { ParseStatementUseCase } from '../application/parseStatement';
import { StatementImportModule } from '../statementImportModule';
import { createReviewHandlers } from './statementReviewController';
import { asyncHandler } from '../../../shared/infrastructure/utils/asyncHandler';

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

/**
 * The largest commit body (#626): ~350 bytes an item, up to ~900 with a long merchant and note — 2000 items
 * (`COMMIT_MAX_ITEMS`) fit. The API's JSON parser leaves this one path to the route (`expressServer.ts`), which reads
 * it only after sign-in.
 */
export const STATEMENT_COMMIT_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

/** The path the API's own JSON parser leaves to the commit's route, as the router of the API sees it. */
export const STATEMENT_COMMIT_PATH = '/statements/commit';

export class StatementController {
  constructor(
    private parse: ParseStatementUseCase,
    private commitUseCase?: CommitStatementUseCase,
    private receipt: ParseReceiptUseCase = new ParseReceiptUseCase(),
  ) {}

  /** POST /api/statements/receipt (#629): the text of a bank's receipt as operations of a statement; nothing is written. */
  parseReceipt = (req: Request, res: Response): void => {
    try {
      const result = this.receipt.execute({ body: req.body });
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  };

  /** POST /api/statements/commit (#626): what the user accepted, written once; the answer is what it became. */
  commit = async (req: Request, res: Response): Promise<void> => {
    try {
      const result = await this.commitUseCase!.execute({ userId: currentUserId(req), body: req.body });
      if (!result.success) return handleControllerError(result.error, res);
      handleControllerSuccess(result.data, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  };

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
 * stranger's 5 MB are not read. Parsing does not resolve the user: it touches no table, so the database stays as it was.
 * `/commit` (#626) is mounted when the module has what it writes with and `userModule` is given.
 */
export function createStatementRoutes(module: StatementImportModule, userModule?: UserModule): Router {
  const commit = module.getCommitStatementUseCase();
  const controller = new StatementController(module.getParseStatementUseCase(), commit, module.getParseReceiptUseCase());
  const router = Router();
  router.use(standardRateLimiter);
  router.post(
    '/parse',
    requireAuth,
    express.raw({ type: STATEMENT_CONTENT_TYPES, limit: STATEMENT_BODY_LIMIT_BYTES }),
    controller.parseFile,
  );
  // A receipt (#629) is its text, a few KB: the API's own JSON parser (100 KB, `expressServer.ts`) has read it before
  // this router; like `/parse` it resolves no user
  router.post('/receipt', requireAuth, controller.parseReceipt);
  // The commit writes for the user, so it resolves one (a new user gets «Карта»); its JSON body, up to 2 MB, is read
  // after sign-in — a stranger's is not
  if (commit && userModule) {
    router.post(
      '/commit',
      requireAuth,
      express.json({ limit: STATEMENT_COMMIT_BODY_LIMIT_BYTES }),
      createResolveCurrentUserMiddleware(userModule),
      asyncHandler(controller.commit),
    );
  }
  // The review (#625) resolves the user: it reads their accounts and records
  const review = module.getReviewStatementUseCase();
  if (review && userModule) router.post('/review', ...createReviewHandlers(review, userModule));
  return router;
}
