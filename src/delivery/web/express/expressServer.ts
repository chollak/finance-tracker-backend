import express, { Router } from 'express';
// Note: Using custom corsHeaders middleware instead of cors package for security
import { TransactionModule } from '../../../modules/transaction/transactionModule';
import { UserModule } from '../../../modules/user/userModule';
import { SubscriptionModule } from '../../../modules/subscription/subscriptionModule';
import { QuickCaptureModule } from '../../../modules/quickCapture/quickCaptureModule';
import { createTransactionRouter } from '../../../modules/transaction/presentation/controllers/transactionController';
import { createAnalyticsRoutes } from '../../../modules/transaction/presentation/controllers/analyticsController';
import { createRegularPaymentsRoutes } from '../../../modules/transaction/presentation/controllers/regularPaymentsController';
import { createAskRoutes } from '../../../modules/transaction/presentation/controllers/askController';
import { createQuickCaptureRouter } from '../../../modules/quickCapture/presentation/controllers/quickCaptureController';
import { createSettingsRoutes } from '../../../modules/user/presentation/controllers/settingsController';
import { createMyDataRoutes } from '../../../modules/user/presentation/controllers/myDataController';
import { CategoryModule } from '../../../modules/category/categoryModule';
import { createCategoryRoutes } from '../../../modules/category/presentation/categoryController';
import { createMerchantRuleRoutes } from '../../../modules/category/presentation/merchantRuleController';
import { AccountModule } from '../../../modules/account/accountModule';
import { createAccountRoutes } from '../../../modules/account/presentation/accountController';
import { createMoveRoutes } from '../../../modules/account/presentation/moveController';
import { createSavingsGoalRoutes } from '../../../modules/account/presentation/savingsGoalController';
import { FxModule } from '../../../modules/fx/fxModule';
import { createFxRoutes } from '../../../modules/fx/presentation/fxController';
import { ExportModule } from '../../../modules/export/exportModule';
import { createExportRoutes } from '../../../modules/export/presentation/exportController';
import { AuthModule } from '../../../modules/auth/authModule';
import { createAuthRoutes } from '../../../modules/auth/presentation/authController';
import { AuditModule } from '../../../modules/audit/auditModule';
import { createAuditRoutes, createGoalRoutes } from '../../../modules/audit/presentation/auditController';
import { SyncModule } from '../../../modules/sync/syncModule';
import { createSyncRoutes } from '../../../modules/sync/presentation/syncController';
import { StatementImportModule } from '../../../modules/statementImport/statementImportModule';
import { createStatementRoutes, STATEMENT_COMMIT_PATH } from '../../../modules/statementImport/presentation/statementController';
import { STATEMENT_REVIEW_PATH } from '../../../modules/statementImport/presentation/statementReviewController';
import { createWebSessionMiddleware } from './middleware/webSessionMiddleware';
import { createAllowedUsersMiddleware } from './middleware/authMiddleware';
import { createAliceSkillRoutes } from '../../messaging/alice/aliceSkillRoutes';
import { resolveUserIdToUUID } from '../../../shared/application/helpers/userIdResolver';
import { AppConfig } from '../../../shared/infrastructure/config/appConfig';
import { createAppSignatureMiddleware } from './middleware/appSignatureMiddleware';

/** Modules of the money model (milestone 10, phase 2); their routes take the user from auth only. */
export interface MoneyModules {
  categoryModule?: CategoryModule;
  accountModule?: AccountModule;
  fxModule?: FxModule;
  /** «Скачать все записи» (FT-126). */
  exportModule?: ExportModule;
  /** Signing in to the web app through the bot and the browser's session cookie (FT-128). */
  authModule?: AuthModule;
  /** The spending audit and its goals (FT-131). */
  auditModule?: AuditModule;
  /** The changes of the iOS app's copy, `GET /api/sync` (#480). */
  syncModule?: SyncModule;
  /** Bank statements: `POST /api/statements/parse` (#624), `/review` (#625) and `/commit` (#626). */
  statementImportModule?: StatementImportModule;
  /** `SELECT 1` on the app's database for `/api/health` (#830); without it the health answer leaves the database out. */
  checkDatabase?: () => Promise<unknown>;
}
import { createSubscriptionRoutes } from './routes/subscriptionRoutes';
import {
  errorHandler,
  notFoundHandler,
  requestLogger,
  corsHeaders,
  securityHeaders
} from './middleware/errorMiddleware';
import { requestIdMiddleware } from './middleware/requestIdMiddleware';
import { createClientErrorRoutes } from './routes/clientErrorRoutes';
import { getTelegramBotStatus } from '../../messaging/telegram/telegramBot';
import { createHealthHandler } from './routes/healthRoutes';

/**
 * The largest JSON body the API reads (#272). Nothing is uploaded since #221; the biggest body a client sends is a
 * record or a phrase — quick capture takes 2000 characters, at most 12 KB of JSON. 100 KB leaves room eight times over;
 * the 10 MB before let anyone have the server read and parse that much on every request.
 */
export const JSON_BODY_LIMIT_BYTES = 100 * 1024;

export function buildServer(
  transactionModule: TransactionModule,
  userModule?: UserModule,
  subscriptionModule?: SubscriptionModule,
  // Kept last and optional: existing callers pass a subset of these positional arguments.
  quickCaptureModule?: QuickCaptureModule,
  moneyModules: MoneyModules = {}
) {
  const router = Router();
  
  // Apply middleware in correct order. The request's id first: every line below carries it (#701)
  router.use(requestIdMiddleware);
  router.use(requestLogger);
  router.use(securityHeaders);
  router.use(corsHeaders);

  // A browser signed in through the bot (FT-128): its session cookie, read before any route and rate limit
  const authModule = moneyModules.authModule;
  if (authModule) {
    router.use(createWebSessionMiddleware(sessionSecret => authModule.getWebSessionUseCase().execute({ sessionSecret })));
  }

  // Closed access (FT-153): someone not in ALLOWED_TELEGRAM_IDS gets 403 here, before any route resolves the user
  router.use(createAllowedUsersMiddleware());

  // The body after closed access (#272): a stranger's is not read at all. JSON only — every client sends JSON, and the
  // form parser (`urlencoded`) had no client; a body over the limit is 413 (errorHandler)
  // The review and the commit of a statement read their own, larger bodies after signing in (#625, #626); any other
  // path, this limit
  const jsonBody = express.json({ limit: JSON_BODY_LIMIT_BYTES });
  const ownBodyPaths = new Set([STATEMENT_REVIEW_PATH, STATEMENT_COMMIT_PATH]);
  // As the router matches them (#635): not case-sensitive, a slash at the end the same path
  const routeKey = (requestPath: string) => requestPath.toLowerCase().replace(/\/$/, '');
  router.use((req, res, next) => (ownBodyPaths.has(routeKey(req.path)) ? next() : jsonBody(req, res, next)));

  // When the iOS app's signature expires (#450): kept after the answer, only for a request its token signed in
  if (userModule) {
    router.use(createAppSignatureMiddleware((telegramId, expiresAt) => userModule.rememberAppSignature(telegramId, expiresAt)));
  }

  // Note: User resolution middleware is applied at route level, not globally.
  // This ensures req.params is available when middleware runs.
  // Each router receives userModule and applies middleware to routes with :userId param.

  // Health check: monitoring and the webapp's offline mode; 503 when the bot failed for good (FT-154)
  router.get('/health', createHealthHandler(getTelegramBotStatus, moneyModules.checkDatabase));

  // Errors the Mini App caught, into the same journal, alerts and tracker as the server's own (#704)
  router.use('/client-errors', createClientErrorRoutes());

  router.use(
    '/transactions',
    createTransactionRouter(
      transactionModule.getCreateTransactionUseCase(),
      transactionModule.getTransactionHistoryUseCase(),
      transactionModule.getGetTransactionByIdUseCase(),
      transactionModule.getDeleteTransactionUseCase(),
      transactionModule.getUpdateTransactionUseCase(),
      subscriptionModule,
      userModule,
      transactionModule.getRestoreTransactionUseCase(),
      transactionModule.getPeriodTotalsUseCase(),
      transactionModule.getFrequentRecordsUseCase()
    )
  );

  // Public route: POST /api/quick-capture (the /api prefix is added in src/index.ts). The web voice routes /api/voice/*
  // are gone (#221): the bot takes a voice from Telegram itself, the iOS app hears it on the phone and sends text here
  // Only with the users (#443): a Telegram id is written under its user, never as it is (#315)
  if (quickCaptureModule && userModule) {
    router.use(
      '/quick-capture',
      createQuickCaptureRouter(quickCaptureModule.getQuickCaptureService(), userModule)
    );
  }

  // Routes of the signed-in user (optional - only if userModule is provided). There is no /api/users (#274): a user is
  // made on the first request (createCurrentUserMiddleware), and settings change through /api/settings
  if (userModule) {
    // Milestone 10 routes take the user from authentication, never from the path
    router.use('/settings', createSettingsRoutes(userModule));
    // «Удалить мои данные» (#773)
    const deleteMyData = userModule.getDeleteMyDataUseCase();
    if (deleteMyData) router.use('/me', createMyDataRoutes(userModule, deleteMyData));
    if (moneyModules.categoryModule) {
      router.use('/categories', createCategoryRoutes(moneyModules.categoryModule, userModule));
      // «Магазин → категория» (roadmap №4)
      router.use('/merchant-rules', createMerchantRuleRoutes(moneyModules.categoryModule.getMerchantRules(), userModule));
    }
    if (moneyModules.accountModule) {
      router.use('/accounts', createAccountRoutes(moneyModules.accountModule, userModule));
      router.use('/moves', createMoveRoutes(moneyModules.accountModule, userModule));
      // «Цели» (roadmap №10)
      router.use('/savings-goals', createSavingsGoalRoutes(moneyModules.accountModule.getSavingsGoals(), userModule));
      // The private Alice skill tells the owner's balances (#914); 404 until ALICE_SKILL_TOKEN is set
      const book = moneyModules.accountModule.getBook();
      router.use('/alice', createAliceSkillRoutes(
        async telegramId => book.summary(await resolveUserIdToUUID(telegramId, userModule)),
        AppConfig.TELEGRAM_ACCESS
      ));
    }
    if (moneyModules.fxModule) {
      router.use('/rates', createFxRoutes(moneyModules.fxModule.getService(), userModule));
    }
    // Web login through the bot and the browser's session (FT-128)
    if (authModule) {
      router.use('/auth', createAuthRoutes(authModule, userModule));
    }
    // All records as CSV: a download, or a file in the chat with the bot (FT-126)
    if (moneyModules.exportModule) {
      router.use('/export', createExportRoutes(moneyModules.exportModule, userModule));
    }
    // The spending audit of the month before and the goals it makes (FT-131)
    if (moneyModules.auditModule) {
      router.use('/audits', createAuditRoutes(moneyModules.auditModule, userModule));
      router.use('/goals', createGoalRoutes(moneyModules.auditModule, userModule));
    }
    // The iOS app's copy: the changes after its cursor, read in one snapshot of the connection that only reads (#480)
    if (moneyModules.syncModule) {
      router.use('/sync', createSyncRoutes(moneyModules.syncModule.getChangesUseCase(), userModule));
    }
    // Analytics with fair comparison (FT-120); a category's analytics needs the user's categories
    const categoryAnalytics = transactionModule.getCategoryAnalyticsUseCase();
    if (categoryAnalytics) {
      router.use('/analytics', createAnalyticsRoutes(transactionModule.getMonthAnalyticsUseCase(), categoryAnalytics, userModule));
    }
    // «Спросить Kapelka» (roadmap №9): a question about the user's money, answered by the AI from counted facts
    const askKapelka = transactionModule.getAskKapelkaUseCase();
    if (askKapelka) {
      router.use('/ask', createAskRoutes(askKapelka, userModule));
    }
    // «Скоро» on Home of the Mini App (#789): the regular payments of the next days
    router.use('/regular-payments', createRegularPaymentsRoutes(transactionModule.getSoonPaymentsUseCase(), userModule));
  }

  // A bank statement as operations (#624), the file up to 5 MB on this route only; what was accepted of it written (#626)
  if (moneyModules.statementImportModule) {
    router.use('/statements', createStatementRoutes(moneyModules.statementImportModule, userModule));
  }

  // Subscription routes (optional - only if both modules are provided)
  if (subscriptionModule && userModule) {
    router.use(
      '/subscription',
      createSubscriptionRoutes(subscriptionModule, userModule)
    );
  }

  // Add 404 handler for unmatched routes
  router.use('*', notFoundHandler);
  
  // Add global error handler (must be last)
  router.use(errorHandler);

  return router;
}
