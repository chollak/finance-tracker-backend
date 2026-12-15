import { AppConfig } from './shared/infrastructure/config/appConfig';
import { TransactionModule } from './modules/transaction/transactionModule';
import { OpenAITranscriptionService } from './modules/voiceProcessing/infrastructure/openAITranscriptionService';
import { DailyLimitedAi } from './modules/voiceProcessing/infrastructure/dailyLimitedAi';
import { AiDailyAllowance } from './shared/domain/ai/aiDailyLimit';
import { VoiceProcessingModule } from './modules/voiceProcessing/voiceProcessingModule';
import { confirmedRecordsFrom } from './modules/voiceProcessing/application/confirmedRecords';
import { QuickCaptureModule } from './modules/quickCapture/quickCaptureModule';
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
  const categoryModule = CategoryModule.create();
  const userModule = UserModule.create({
    // «Удалить мои данные» forgets what the person's corrections taught too (#773)
    learningForgetter: transactionLearning,
    // The default account must be a visible account in сум (FT-101, FT-149); accountModule is created below
    accountCheck: (userId, accountId) => accountModule.getBook().canBeDefaultAccount(userId, accountId),
  });

  // USD rate (FT-102): the user's own rate from settings, else the Central Bank's
  const fxModule = FxModule.create({
    get: userId => userModule.ownUsdRate(userId),
    set: (userId, rate) => userModule.setOwnUsdRate(userId, rate),
  });

  // Records are written to the user's accounts (FT-101); the default account comes from settings
  const accountModule = AccountModule.create({
    defaultAccount: userId => userModule.defaultAccountId(userId),
    rates: fxModule.getService(),
    cbuRates: fxModule.getService(),
    // The account screen lists the account's records next to its moves (FT-104); transactionModule is created below
    records: {
      recordsOf: (userId, accountId, range) => transactionModule.recordsOfAccount(userId, accountId, range),
      latestDayBefore: (userId, accountId, day) => transactionModule.latestAccountDayBefore(userId, accountId, day),
    },
  });

  // Create SubscriptionModule with repositories
  const subscriptionRepository = RepositoryFactory.createSubscriptionRepository();
  const usageLimitRepository = RepositoryFactory.createUsageLimitRepository();
  // The admin grant goes only to a user that exists (#230)
  const grantTargets = { exists: (userId: string) => userModule.exists(userId) };
  const subscriptionModule = new SubscriptionModule(subscriptionRepository, usageLimitRepository, grantTargets, {
    freeLimitsEnabled: AppConfig.FREE_LIMITS_ENABLED,
  });

  // Each person's AI readings a day are limited (#770): one person cannot spend the OpenAI key
  const openAIService = new DailyLimitedAi(
    new OpenAITranscriptionService(AppConfig.OPENAI_API_KEY), new AiDailyAllowance(AppConfig.AI_DAILY_LIMIT)
  );

  const transactionModule = TransactionModule.create({
    // Records point at the user's categories (FT-099) and accounts (FT-101)
    categoryResolver: categoryModule.getCatalog(),
    accountResolver: accountModule.getBook(),
    // A category correction in the Mini App or the bot teaches the parser (FT-184)
    categoryLessons: transactionLearning,
    // Dollars in totals convert at the user's effective rate (FT-103)
    usdRates: fxModule.getService(),
    // Usage counters go down when a record is deleted
    subscriptions: { subscriptionModule, userModule },
    // «Спросить Kapelka» (roadmap №9): the AI answers a question from the facts the server counts
    questionAnswerer: openAIService,
    // «сколько положить на вклад до зарплаты» (#978): balances, and the accounts money is put aside on
    askAccounts: userId => accountModule.accountsForAsk(userId),
  });

  // Learned patterns: a category they give is not the AI's guess (FT-138)
  const voiceModule = new VoiceProcessingModule(
    openAIService, transactionModule, categoryModule.getCatalog(), transactionLearning, categoryModule.getMerchantRules(),
    // «перевёл 200к с карты на наличные» moves money between the accounts (#763), not a record
    accountModule.ownTransfers(),
    // «Проверить» (#920): what the user already looked at — a payment like it comes without «!»
    confirmedRecordsFrom(
      (userId, limit) => transactionModule.getRepository().findByUserId(userId, limit),
      userId => categoryModule.getCatalog().listForUser(userId)
    )
  );

  // Shared quick-capture boundary: wraps the existing text pipeline for API/Telegram/Mini App clients
  // A repeated clientId returns the records the first capture wrote (FT-106) and what it did not write (#440)
  const quickCaptureModule = QuickCaptureModule.create(
    voiceModule, transactionModule, transactionModule.getCreateTransactionUseCase(), RepositoryFactory.createCaptureLeftoversRepository(),
    // «удали вчерашнее такси» (#896): a command over past records goes to the assistant of «Спросить Kapelka»
    transactionModule.getAskKapelkaUseCase()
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
  const statementImportModule = StatementImportModule.create({
    commit: commitSourcesFrom(
      transactionModule.getCreateTransactionUseCase(), accountModule.getBook(), userId => accountModule.movesOfUser(userId),
    ),
    // Its review (#625) reads the user's accounts, records, moves and categories, and what corrections taught (FT-184)
    review: {
      accounts: userId => accountModule.getRepository().findByUserId(userId),
      records: userId => transactionModule.getRepository().findByUserId(userId),
      moves: userId => accountModule.movesOfUser(userId),
      categories: userId => categoryModule.getCatalog().listForUser(userId),
      learnedMerchants: userId => transactionLearning.learnedMerchants(userId),
      merchantRules: userId => categoryModule.getMerchantRules().rulesOf(userId),
    },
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
