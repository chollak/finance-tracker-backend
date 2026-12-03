import { Router, Request } from 'express';
import { CreateTransactionUseCase } from '../../application/createTransaction';
import { GetTransactionHistoryUseCase } from '../../application/getTransactionHistory';
import { GetPeriodTotalsUseCase } from '../../application/getPeriodTotals';
import { GetFrequentRecordsUseCase } from '../../application/getFrequentRecords';
import { GetTransactionByIdUseCase } from '../../application/getTransactionById';
import { DeleteTransactionUseCase, RestoreTransactionUseCase } from '../../application/deleteTransaction';
import { UpdateTransactionUseCase } from '../../application/updateTransaction';
import { UpdateTransactionWithLearningUseCase } from '../../application/updateTransactionWithLearning';
import { Transaction } from '../../domain/transactionEntity';
import { TransactionValidator } from '../../../../shared/application/validation/transactionValidator';
import { handleControllerError, handleControllerSuccess, getStringParam } from '../../../../shared/infrastructure/utils/controllerHelpers';
import { AuthorizationError, ErrorFactory, NotFoundError } from '../../../../shared/domain/errors/AppError';
import { SUCCESS_MESSAGES } from '../../../../shared/domain/constants/messages';
import { SubscriptionModule } from '../../../subscription/subscriptionModule';
import { UserModule } from '../../../user/userModule';
import {
  verifyOwnership,
  requireAuth,
} from '../../../../delivery/web/express/middleware/authMiddleware';
import { standardRateLimiter } from '../../../../delivery/web/express/middleware/rateLimitMiddleware';
import {
  createCurrentUserMiddleware,
  createResolveCurrentUserMiddleware,
  currentUserId,
} from '../../../../delivery/web/express/middleware/currentUserMiddleware';
import { verifyResourceOwnership } from '../../../../shared/infrastructure/utils/ownershipVerification';
import { createLogger, LogCategory } from '../../../../shared/infrastructure/logging';
// Import for type extensions on Express.Request
import '../../../../delivery/web/express/middleware/authMiddleware';

const logger = createLogger(LogCategory.TRANSACTION);

/**
 * Fetch transaction and verify ownership
 * Uses shared verifyResourceOwnership helper for consistent behavior
 * Returns null if transaction not found or ownership verification fails
 */
async function verifyTransactionOwnershipWithResult(
  req: Request,
  transactionId: string,
  getByIdUseCase: GetTransactionByIdUseCase,
  userModule?: UserModule,
  options?: { includeDeleted?: boolean }
): Promise<{ success: true; transaction: Transaction } | { success: false; error: Error }> {
  const result = await getByIdUseCase.execute(transactionId, options);

  if (!result.success) {
    return { success: false, error: result.error };
  }

  try {
    await verifyResourceOwnership(req, result.data, userModule, {
      resourceType: 'transaction',
    });
    return { success: true, transaction: result.data };
  } catch (error) {
    // Someone else's record that `GET` does not find — deleted or archived — is `404` here too, as `GET` answers it
    // (#578): `403` would tell the id exists. Someone else's record `GET` finds stays `403` on every route. Only the
    // refusal becomes `404`: any other failure — the database while the user is looked up — goes on as it was (#585)
    if (error instanceof AuthorizationError && isHiddenFromReaders(result.data)) {
      return { success: false, error: new NotFoundError('Transaction', transactionId) };
    }
    return { success: false, error: error as Error };
  }
}

/** A record `GET /:id` does not find: deleted (FT-105) or archived before #273 (#353). */
function isHiddenFromReaders(transaction: Transaction): boolean {
  return Boolean(transaction.deletedAt) || Boolean(transaction.isArchived);
}

export function createTransactionRouter(
  createUseCase: CreateTransactionUseCase,
  historyUseCase: GetTransactionHistoryUseCase,
  getByIdUseCase: GetTransactionByIdUseCase,
  deleteUseCase: DeleteTransactionUseCase,
  updateUseCase: UpdateTransactionUseCase,
  updateWithLearningUseCase: UpdateTransactionWithLearningUseCase,
  // Kept for the router's call signature; usage is counted in CreateTransactionUseCase.
  _subscriptionModule?: SubscriptionModule,
  userModule?: UserModule,
  restoreUseCase?: RestoreTransactionUseCase,
  periodTotalsUseCase?: GetPeriodTotalsUseCase,
  frequentRecordsUseCase?: GetFrequentRecordsUseCase
): Router {
  const router = Router();

  // Apply rate limiting to all routes
  router.use(standardRateLimiter);

  // Usage is counted by CreateTransactionUseCase, once per created transaction — a route-level
  // increment here counted every POST twice.
  // The record is the signed-in user's (FT-162): the body's userId is never read as the owner. The Mini App's outbox
  // still sends one; it must be the signed-in user's Telegram id (verifyOwnership: someone else's is 403, checked
  // before anything is resolved), and the owner is then taken from authentication.
  if (userModule) {
    router.post('/', requireAuth, verifyOwnership, createResolveCurrentUserMiddleware(userModule), async (req, res) => {
      try {
        // Validate input using our new validation system
        const validationResult = TransactionValidator.validate({ ...req.body, userId: currentUserId(req) });

        if (!validationResult.success) {
          // Return validation errors in standardized format
          const validationError = ErrorFactory.validation(
            `Validation failed: ${validationResult.error.map(e => e.message).join(', ')}`
          );
          return handleControllerError(validationError, res);
        }

        const transaction = validationResult.data;
        // A repeat of a clientId the user already sent answers 200 with that record, deleted or not (FT-106)
        let repeat: Transaction | undefined;
        const createResult = await createUseCase.execute(transaction, { onRepeat: existing => { repeat = existing; } });

        if (!createResult.success) {
          return handleControllerError(createResult.error, res);
        }

        if (repeat) {
          return handleControllerSuccess({ id: repeat.id, transaction: repeat, repeated: true }, res, 200);
        }
        handleControllerSuccess(
          { id: createResult.data, transaction },
          res,
          201,
          SUCCESS_MESSAGES.TRANSACTION_CREATED
        );
      } catch (error) {
        handleControllerError(error, res);
      }
    });
  }

  // History with search and filters (FT-107): the user from authentication, never from the query.
  // Replaces the admin list of everyone's records. The iOS app reads it with its session (#454).
  if (userModule) {
    router.get('/', ...createCurrentUserMiddleware(userModule), async (req, res) => {
      try {
        const result = await historyUseCase.execute({ userId: currentUserId(req), query: req.query as Record<string, unknown> });
        if (!result.success) return handleControllerError(result.error, res);
        handleControllerSuccess(result.data, res);
      } catch (error) {
        handleControllerError(error, res);
      }
    });
  }

  // Income and expenses of a period through the one totals service (FT-111: the month tiles on Home).
  // The user from authentication; registered before /:id so «totals» is not read as a record id.
  if (userModule && periodTotalsUseCase) {
    router.get('/totals', ...createCurrentUserMiddleware(userModule), async (req, res) => {
      try {
        const result = await periodTotalsUseCase.execute({ userId: currentUserId(req), query: req.query as Record<string, unknown> });
        if (!result.success) return handleControllerError(result.error, res);
        handleControllerSuccess(result.data, res);
      } catch (error) {
        handleControllerError(error, res);
      }
    });
  }

  // The user's frequent expenses for the quick chips over the composer (FT-114). The user from
  // authentication; registered before /:id so «frequent» is not read as a record id.
  if (userModule && frequentRecordsUseCase) {
    router.get('/frequent', ...createCurrentUserMiddleware(userModule), async (req, res) => {
      try {
        const result = await frequentRecordsUseCase.execute({ userId: currentUserId(req) });
        if (!result.success) return handleControllerError(result.error, res);
        handleControllerSuccess(result.data, res);
      } catch (error) {
        handleControllerError(error, res);
      }
    });
  }

  // The routes on one record sign in first, as every route does (#271): without a user 401 before the record is read,
  // so the answer does not tell which ids exist. Then the record must be the signed-in user's: 403, unknown 404
  router.get('/:id', requireAuth, async (req, res) => {
    try {
      const transactionId = getStringParam(req, 'id');

      if (!transactionId) {
        const error = ErrorFactory.validation('Transaction ID is required');
        return handleControllerError(error, res);
      }

      // Verify ownership before returning transaction
      const ownershipResult = await verifyTransactionOwnershipWithResult(req, transactionId, getByIdUseCase, userModule);
      if (!ownershipResult.success) {
        return handleControllerError(ownershipResult.error, res);
      }

      handleControllerSuccess(ownershipResult.transaction, res);
    } catch (error) {
      handleControllerError(error, res);
    }
  });

  // The iOS app deletes, restores and changes the category of its user's records with its session (#454)
  router.delete('/:id', requireAuth, async (req, res) => {
    try {
      const transactionId = getStringParam(req, 'id');

      if (!transactionId) {
        const error = ErrorFactory.validation('Transaction ID is required');
        return handleControllerError(error, res);
      }

      // Verify ownership before deleting
      const ownershipResult = await verifyTransactionOwnershipWithResult(req, transactionId, getByIdUseCase, userModule);
      if (!ownershipResult.success) {
        return handleControllerError(ownershipResult.error, res);
      }

      const deleteResult = await deleteUseCase.execute({ id: transactionId });
      if (!deleteResult.success) {
        return handleControllerError(deleteResult.error, res);
      }

      // Deleted softly (FT-105): POST /:id/restore brings it back
      handleControllerSuccess(
        { message: SUCCESS_MESSAGES.TRANSACTION_DELETED, id: transactionId },
        res,
        200,
        SUCCESS_MESSAGES.TRANSACTION_DELETED
      );
    } catch (error) {
      handleControllerError(error, res);
    }
  });

  if (restoreUseCase) {
    /** «Отменить» after a delete (FT-105): the record comes back to lists, balances and totals. */
    router.post('/:id/restore', requireAuth, async (req, res) => {
      try {
        const transactionId = getStringParam(req, 'id');
        if (!transactionId) {
          return handleControllerError(ErrorFactory.validation('Transaction ID is required'), res);
        }

        const ownershipResult = await verifyTransactionOwnershipWithResult(
          req, transactionId, getByIdUseCase, userModule, { includeDeleted: true }
        );
        if (!ownershipResult.success) {
          return handleControllerError(ownershipResult.error, res);
        }

        const result = await restoreUseCase.execute({ id: transactionId });
        if (!result.success) return handleControllerError(result.error, res);
        handleControllerSuccess(result.data, res);
      } catch (error) {
        handleControllerError(error, res);
      }
    });
  }

  router.put('/:id', requireAuth, async (req, res) => {
    try {
      const transactionId = getStringParam(req, 'id');

      if (!transactionId) {
        const error = ErrorFactory.validation('Transaction ID is required');
        return handleControllerError(error, res);
      }

      // Verify ownership before updating
      const ownershipResult = await verifyTransactionOwnershipWithResult(req, transactionId, getByIdUseCase, userModule);
      if (!ownershipResult.success) {
        return handleControllerError(ownershipResult.error, res);
      }

      // Validate the update data - allow partial updates
      const allowedFields = ['amount', 'amountMinor', 'category', 'categoryId', 'accountId', 'currency', 'description', 'date', 'type', 'semanticType', 'needsReview', 'merchant'];
      const updates: Record<string, unknown> = {};

      for (const field of allowedFields) {
        if (req.body[field] !== undefined) {
          updates[field] = req.body[field];
        }
      }

      // Ensure we have at least one field to update
      if (Object.keys(updates).length === 0) {
        const error = ErrorFactory.validation('At least one field must be provided for update');
        return handleControllerError(error, res);
      }

      // An edit made over values the client saw (#480): groups changed elsewhere are not written and come back in
      // `conflicts`. Only such an edit's answer has the field; without `expected` the answer is as before
      if (req.body.expected !== undefined) {
        const checked = await updateUseCase.executeChecked({ id: transactionId, ...updates }, req.body.expected);
        if (!checked.success) return handleControllerError(checked.error, res);
        return handleControllerSuccess(
          { ...checked.data.record, conflicts: checked.data.conflicts },
          res,
          200,
          SUCCESS_MESSAGES.TRANSACTION_UPDATED
        );
      }

      // Check if we have learning context
      const hasLearningContext = req.body.userId && req.body.originalText && req.body.originalParsing;

      logger.debug('Transaction update request', {
        transactionId,
        hasLearningContext,
        userId: req.body.userId?.substring(0, 8),
        updates: Object.keys(updates)
      });

      let updateResult;
      if (hasLearningContext) {
        logger.debug('Using learning-enabled update');
        // Use learning-enabled update
        updateResult = await updateWithLearningUseCase.execute({
          id: transactionId,
          ...updates,
          // The record's owner, verified above — never a userId the body names
          userId: ownershipResult.transaction.userId,
          originalText: req.body.originalText,
          originalParsing: req.body.originalParsing
        });
      } else {
        logger.debug('Using regular update (no learning context)');
        // Use regular update
        updateResult = await updateUseCase.execute({
          id: transactionId,
          ...updates
        });
      }

      if (!updateResult.success) {
        return handleControllerError(updateResult.error, res);
      }

      handleControllerSuccess(
        updateResult.data,
        res,
        200,
        SUCCESS_MESSAGES.TRANSACTION_UPDATED
      );
    } catch (error) {
      handleControllerError(error, res);
    }
  });

  return router;
}
