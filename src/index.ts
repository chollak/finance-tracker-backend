import 'reflect-metadata'; // Required for TypeORM decorators
import path from 'path';
import { buildServer } from './delivery/web/express/expressServer';
import { createHttpApp } from './delivery/web/express/httpApp';
import { startTelegramBot, TelegramBotHandle } from './delivery/messaging/telegram/telegramBot';
import { createModules } from './appModules';
import { AppConfig } from './shared/infrastructure/config/appConfig';
import { ConfigurationError } from './shared/domain/errors/AppError';
import { initializeDatabases, closeDatabase, AppDataSource } from './shared/infrastructure/database/database.config';
import { createLogger, flushLogs, LogCategory } from './shared/infrastructure/logging';
import { registerLoggerFactory } from './shared/application/logging';
import { BOT_STOP_GRACE_MS, closeHttpServer, createGracefulShutdown } from './delivery/runtime/gracefulShutdown';
import { createBotFailureHandler } from './delivery/runtime/botFailurePolicy';
import { flushErrorTracking, startErrorTracking } from './shared/infrastructure/observability/errorTracking';
import { startMetrics } from './shared/infrastructure/metrics/startMetrics';

// Register infrastructure logger for application layer use
// This is the composition root - where we wire up dependencies
registerLoggerFactory(createLogger);

const logger = createLogger(LogCategory.SYSTEM);

// Errors with their stack to the error tracker (#704); nothing without ERROR_TRACKING_DSN
if (startErrorTracking()) logger.info('Error tracking on');

/**
 * A crash is an `error` line first (#702, #704): it reaches the journal, the admins' alert and the tracker. Then the
 * process exits 1 as Node would, after a moment for the alert and the tracker to send — systemd starts it again.
 */
function exitOnCrash(kind: 'uncaughtException' | 'unhandledRejection', reason: unknown): void {
  logger.error(`Process crashed: ${kind}`, reason instanceof Error ? reason : new Error(String(reason)));
  void flushOutside().finally(() => setTimeout(() => process.exit(1), 500));
}

/** What is still batched for the tracker and Better Stack Logs (#704, #705), at most two seconds. */
function flushOutside(): Promise<unknown> {
  const limit = new Promise(resolve => setTimeout(resolve, 2000).unref());
  return Promise.race([Promise.all([flushErrorTracking(2000), flushLogs()]), limit]);
}
process.on('uncaughtException', error => exitOnCrash('uncaughtException', error));
process.on('unhandledRejection', reason => exitOnCrash('unhandledRejection', reason));

// Environment validation function
function validateEnv(): void {
  const validation = AppConfig.validate();
  
  if (!validation.isValid) {
    logger.error('Configuration validation failed', null, { errors: validation.errors });

    throw new ConfigurationError(
      `Missing required configuration: ${validation.errors.join(', ')}`
    );
  }

  logger.info('Configuration validated successfully');
}

async function startApplication() {
  try {
    validateEnv();
    
    // Initialize database first: the app's connection and its migrations, then the read-only one of sync (#480)
    await initializeDatabases();
    // Counters of calls, failures and answers, and the morning digest to the admins (#703)
    const metrics = startMetrics(AppDataSource);

    const { categoryModule, accountModule, fxModule, transactionModule, voiceModule, quickCaptureModule, userModule, subscriptionModule, botMessageModule, notificationModule, exportModule, authModule, auditModule, syncModule, statementImportModule } = createModules();
    // Tombstones of the iOS app's copy older than 90 days (#480)
    const purged = await syncModule.purgeOldTombstones();
    if (purged > 0) logger.info('Old sync tombstones removed', { count: purged });
    // What phrases left out, kept for their repeat, older than 90 days (#686)
    const purgedLeftovers = await quickCaptureModule.purgeOldLeftovers();
    if (purgedLeftovers > 0) logger.info('Old capture leftovers removed', { count: purgedLeftovers });
    // The API under /api and the web app on the root (#272: no X-Powered-By, no /webapp redirect)
    const app = createHttpApp(
      buildServer(transactionModule, userModule, subscriptionModule, quickCaptureModule, { categoryModule, accountModule, fxModule, exportModule, authModule, auditModule, syncModule, statementImportModule, checkDatabase: () => AppDataSource.query('SELECT 1') }),
      path.join(__dirname, '../public/webapp')
    );

    // The Central Bank USD rate: at start, then until today's rate is in (FT-102)
    fxModule.getService().startDailyRefresh();

    const port = process.env.PORT || 3000;

    // Started once the server listens; a signal before that has no bot to stop
    let telegramBot: TelegramBotHandle | undefined;

    // One way out (FT-154): a signal exits 0; the bot failing for good in production exits 1 so systemd restarts us
    const shutdown = createGracefulShutdown(
      {
        stopSchedulers: () => {
          fxModule.getService().stop();
          notificationModule.getDailySummary().stop();
          notificationModule.getReminders()?.stop();
          notificationModule.getApplePaySilence()?.stop();
          notificationModule.getAppSignature()?.stop();
        },
        // The message being handled finishes before the database closes (FT-167)
        stopBot: () => telegramBot?.stop(BOT_STOP_GRACE_MS) ?? Promise.resolve(),
        closeHttpServer: () => closeHttpServer(server),
        // The statement commit's own connection (#626), then the app's two
        closeDatabase: async () => {
          // The counters in memory first: they are written to the database (#703)
          await metrics.stop();
          await statementImportModule.close();
          await closeDatabase();
        },
      },
      // A macrotask before exiting lets the last log lines reach stdout (journald)
      // and the lines still batched for Better Stack go first (#705)
      { exit: code => void flushOutside().finally(() => setImmediate(() => process.exit(code))), logger }
    );
    const onPollingFailed = createBotFailureHandler({ nodeEnv: AppConfig.NODE_ENV, shutdown, logger });

    const server = app.listen(port, () => {
      logger.info('Server started', { port });
      // Start Telegram bot after HTTP server is ready
      telegramBot = startTelegramBot(voiceModule, transactionModule, userModule, quickCaptureModule, subscriptionModule, categoryModule, accountModule, botMessageModule, notificationModule, authModule, { onPollingFailed });
    });

    process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
    process.on('SIGINT', () => void shutdown('SIGINT', 0));

  } catch (error) {
    logger.error('Application startup failed', error as Error);
    process.exit(1);
  }
}

// Start the application
void startApplication();
