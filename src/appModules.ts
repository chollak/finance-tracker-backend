import { AppConfig } from './shared/infrastructure/config/appConfig';
import { TransactionModule } from './modules/transaction/transactionModule';
import { OpenAITranscriptionService } from './modules/voiceProcessing/infrastructure/openAITranscriptionService';
import { DailyLimitedAi } from './modules/voiceProcessing/infrastructure/dailyLimitedAi';
import { AiDailyAllowance } from './shared/domain/ai/aiDailyLimit';
import { VoiceProcessingModule } from './modules/voiceProcessing/voiceProcessingModule';
import { QuickCaptureModule } from './modules/quickCapture/quickCaptureModule';
import { DebtModule } from './modules/debt/debtModule';
import { UserModule } from './modules/user/userModule';
import { SubscriptionModule } from './modules/subscription/subscriptionModule';
import { RepositoryFactory } from './shared/infrastructure/database/repositoryFactory';
import { CategoryModule } from './modules/category/categoryModule';
import { AccountModule } from './modules/account/accountModule';
import { FxModule } from './modules/fx/fxModule';
import { BotMessageModule } from './modules/botMessage/botMessageModule';
import { NotificationModule } from './modules/notification/notificationModule';
import { ExportModule } from './modules/export/exportModule';
import { StatementImportModule, commitSourcesFrom } from './modules/statementImport/statementImportModule';
import { AuthModule } from './modules/auth/authModule';
import { AuditModule } from './modules/audit/auditModule';
import { SyncModule } from './modules/sync/syncModule';
import { transactionLearning } from './shared/application/learning/transactionLearning';

export function createModules() {
  // Core modules (no dependencies on subscription)
  const categoryModule = CategoryModule.create();
  const transactionModule = TransactionModule.create();
  // Records point at the user's categories (FT-099)
  transactionModule.setCategoryResolver(categoryModule.getCatalog());
  // A category correction in the Mini App or the bot teaches the parser (FT-184)
  transactionModule.setCategoryLessons(transactionLearning);
  const userModule = UserModule.create();
  // «Удалить мои данные» forgets what the person's corrections taught too (#773)
  userModule.setLearningForgetter(transactionLearning);

  // Records are written to the user's accounts (FT-101); the default account comes from settings
  const accountModule = AccountModule.create();
  transactionModule.setAccountResolver(accountModule.getBook());
  accountModule.getBook().setDefaultAccountSource(userId => userModule.defaultAccountId(userId));
  userModule.setAccountCheck((userId, accountId) => accountModule.getBook().canBeDefaultAccount(userId, accountId));
  // The account screen lists the account's records next to its moves (FT-104)
  accountModule.setRecordSource({ recordsOf: (userId, accountId) => transactionModule.recordsOfAccount(userId, accountId) });

  // USD rate (FT-102): the user's own rate from settings, else the Central Bank's
  const fxModule = FxModule.create({
    get: userId => userModule.ownUsdRate(userId),
    set: (userId, rate) => userModule.setOwnUsdRate(userId, rate),
  });
  accountModule.getBook().setRateProvider(fxModule.getService());
  accountModule.setCbuRates(fxModule.getService());
  transactionModule.setUsdRateSource(fxModule.getService());

  // Create SubscriptionModule with repositories
  const subscriptionRepository = RepositoryFactory.createSubscriptionRepository();
  const usageLimitRepository = RepositoryFactory.createUsageLimitRepository();
  // The admin grant goes only to a user that exists (#230)
  const grantTargets = { exists: (userId: string) => userModule.exists(userId) };
  const subscriptionModule = new SubscriptionModule(subscriptionRepository, usageLimitRepository, grantTargets, {
    freeLimitsEnabled: AppConfig.FREE_LIMITS_ENABLED,
  });

  // Set subscription dependencies for TransactionModule (for decrementing on delete)
  transactionModule.setSubscriptionDependencies(subscriptionModule, userModule);

  // What is left of debts (#265): the frozen capture path still takes CreateDebtUseCase until #266
  const debtModule = DebtModule.create(transactionModule);

  // Each person's AI readings a day are limited (#770): one person cannot spend the OpenAI key
  const openAIService = new DailyLimitedAi(
    new OpenAITranscriptionService(AppConfig.OPENAI_API_KEY), new AiDailyAllowance(AppConfig.AI_DAILY_LIMIT)
  );
  // «Спросить Kapelka» (roadmap №9): the AI answers a question from the facts the server counts
  transactionModule.setQuestionAnswerer(openAIService);
  // Learned patterns: a category they give is not the AI's guess (FT-138)
  const voiceModule = new VoiceProcessingModule(
    openAIService, transactionModule, debtModule, categoryModule.getCatalog(), transactionLearning, categoryModule.getMerchantRules()
  );
  // «перевёл 200к с карты на наличные» moves money between the accounts (#763), not a record
  voiceModule.setOwnTransfers(accountModule.ownTransfers());

  // Shared quick-capture boundary: wraps the existing text pipeline for API/Telegram/Mini App clients
  // A repeated clientId returns the records the first capture wrote (FT-106) and what it did not write (#440)
  const quickCaptureModule = QuickCaptureModule.create(
    voiceModule, transactionModule, transactionModule.getCreateTransactionUseCase(), RepositoryFactory.createCaptureLeftoversRepository()
  );

  // Which records each bot confirmation shows: «Изменить», «Вернуть» and /undo survive a restart (FT-122)
  const botMessageModule = BotMessageModule.create();

  // «Скачать все записи» (FT-126): records and moves that are not deleted, as CSV — downloaded or sent to the bot chat
  const exportModule = ExportModule.create({
    records: userId => transactionModule.getRepository().findByUserId(userId),
    moves: userId => accountModule.movesOfUser(userId),
    accounts: userId => accountModule.getRepository().findByUserId(userId),
  });

  // Web login through the bot (FT-128, decision Д4): the link, the answer in the bot, the browser's session
  const authModule = AuthModule.create();

  // The spending audit and its goals (FT-130, FT-131): records, categories and the rate as in every total (FT-103)
  const periodTotals = transactionModule.getPeriodTotalsService();
  const auditModule = AuditModule.create({
    recordsBetween: (userId, from, to) => transactionModule.getRepository().getByUserIdAndDateRange(userId, from, to),
    firstRecordDate: userId => transactionModule.getRepository().findFirstRecordDate(userId),
    categories: userId => categoryModule.getCatalog().listForUser(userId),
    usdRateMinor: (userId, records) => periodTotals.usdRateFor(userId, records),
  });

  // Итоги дня at the chosen time, /today and /month (FT-124); the goal, subscription and audit reminders (FT-133) —
  // each sent at most once
  const notificationModule = NotificationModule.create(transactionModule, userModule, auditModule);

  // The iOS app's copy (#480): before its snapshot, the lists that make «Карта» and the starter categories of a new user
  const syncModule = SyncModule.create({ accounts: accountModule.getBook(), categories: categoryModule.getCatalog() });

  // Bank statements: a TBC statement or a Payme export read into operations (#624); what the user accepted of one,
  // checked as every record and move is and written once (#626)
  const statementImportModule = StatementImportModule.create(
    commitSourcesFrom(transactionModule.getCreateTransactionUseCase(), accountModule.getBook())
  );
  // Its review (#625) reads the user's accounts, records, moves and categories, and what corrections taught (FT-184)
  statementImportModule.setReviewSources({
    accounts: userId => accountModule.getRepository().findByUserId(userId),
    records: userId => transactionModule.getRepository().findByUserId(userId),
    moves: userId => accountModule.movesOfUser(userId),
    categories: userId => categoryModule.getCatalog().listForUser(userId),
    learnedMerchants: userId => transactionLearning.learnedMerchants(userId),
    merchantRules: userId => categoryModule.getMerchantRules().rulesOf(userId),
  });

  return {
    categoryModule,
    accountModule,
    fxModule,
    transactionModule,
    voiceModule,
    quickCaptureModule,
    userModule,
    subscriptionModule,
    botMessageModule,
    notificationModule,
    exportModule,
    authModule,
    auditModule,
    syncModule,
    statementImportModule,
  };
}
