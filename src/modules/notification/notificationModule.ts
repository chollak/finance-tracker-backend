import { NotificationLogRepository } from './domain/notificationLog';
import { SummaryNumbers, SummaryService } from './application/summaryService';
import { DailySummaryNotifier, RecipientSource } from './application/dailySummaryNotifier';
import { ReminderRecipientSource, RemindersNotifier } from './application/remindersNotifier';
import { ReminderSources } from './domain/reminders';
import { ApplePaySilenceNotifier, ApplePaySilenceRecipientSource } from './application/applePaySilenceNotifier';
import { ApplePayPayments, applePaySilenceOwner } from './domain/applePaySilence';
import { AppSignatureNotifier, AppSignatureRecipientSource } from './application/appSignatureNotifier';
import { APPLE_PAY_SOURCE } from '../transaction/domain/recordSource';
import { shortcutCaptureAccess } from '../../shared/domain/access/shortcutCaptureAccess';
import { RepositoryFactory } from '../../shared/infrastructure/database/repositoryFactory';
import { TransactionModule } from '../transaction/transactionModule';
import { UserModule } from '../user/userModule';
import { AuditModule } from '../audit/auditModule';
import { GoalView } from '../audit/application/auditViews';
import { NotFoundError } from '../../shared/domain/errors/AppError';
import { Result } from '../../shared/domain/types/Result';
import { TelegramAccess, telegramIdOf } from '../../shared/domain/access/telegramAccess';
import { AppConfig } from '../../shared/infrastructure/config/appConfig';
import { DEFAULT_TIME_ZONE } from '../../shared/domain/dates/dateOnly';

/**
 * Notices the bot sends on its own and the summaries behind them: итоги дня at the chosen time, /today and /month
 * (FT-124); the goal, subscription and audit reminders after the audit (FT-133). What went out and about what is kept
 * in `notifications_log`, so nothing goes out twice. The numbers are the transaction module's — the totals service of
 * FT-103 and the analytics of FT-120 — and the audit module's goals and audits (FT-131); who gets a notice and when
 * comes from the users and their settings — only those in ALLOWED_TELEGRAM_IDS (FT-153): the base also keeps test users.
 * The note «Два дня нет оплат Apple Pay» goes to the owner of the Shortcut token alone (#451), and so does the reminder
 * the day before the iOS build's signature ends (#450).
 */
export class NotificationModule {
  private summaries: SummaryService;
  private dailySummary: DailySummaryNotifier;
  private reminders?: RemindersNotifier;
  private applePaySilence?: ApplePaySilenceNotifier;
  private appSignature?: AppSignatureNotifier;

  /**
   * `shortcutOwner` — the Telegram id of SHORTCUT_CAPTURE_OWNER when the Shortcut token is set with it; without it the
   * Apple Pay note is off (#451). `create` reads it from the environment.
   */
  constructor(
    repository: NotificationLogRepository,
    sources: {
      transactionModule: TransactionModule;
      userModule: UserModule;
      auditModule?: AuditModule;
      access?: TelegramAccess;
      shortcutOwner?: string | null;
    },
    now: () => Date = () => new Date()
  ) {
    const access = sources.access ?? AppConfig.TELEGRAM_ACCESS;
    this.summaries = new SummaryService(summaryNumbers(sources.transactionModule));
    this.dailySummary = new DailySummaryNotifier(repository, summaryRecipients(sources.userModule, access), this.summaries, now);
    if (sources.auditModule) {
      this.reminders = new RemindersNotifier(repository, reminderRecipients(sources.userModule, access), reminderSources(sources.auditModule), now);
    }
    const shortcutOwner = sources.shortcutOwner ? telegramIdOf(sources.shortcutOwner) : null;
    if (shortcutOwner) {
      const recipients = applePaySilenceRecipients(sources.userModule, access, shortcutOwner);
      this.applePaySilence = new ApplePaySilenceNotifier(repository, recipients, applePayPayments(sources.transactionModule), now);
      this.appSignature = new AppSignatureNotifier(repository, appSignatureRecipients(sources.userModule, access, shortcutOwner), now);
    }
  }

  static create(transactionModule: TransactionModule, userModule: UserModule, auditModule: AuditModule): NotificationModule {
    return new NotificationModule(RepositoryFactory.createNotificationLogRepository(), {
      transactionModule, userModule, auditModule, shortcutOwner: shortcutOwnerFromEnv(),
    });
  }

  /** Итоги дня и месяца: the daily summary, /today, /month. */
  getSummaries(): SummaryService {
    return this.summaries;
  }

  /** The scheduler of the daily summary; the bot starts it with its sender. */
  getDailySummary(): DailySummaryNotifier {
    return this.dailySummary;
  }

  /** The scheduler of the goal, subscription and audit reminders and the answers to them; none without the audit module. */
  getReminders(): RemindersNotifier | undefined {
    return this.reminders;
  }

  /** The scheduler of «Два дня нет оплат Apple Pay» (#451); none without the Shortcut token and its owner. */
  getApplePaySilence(): ApplePaySilenceNotifier | undefined {
    return this.applePaySilence;
  }

  /** The scheduler of the reminder the day before the iOS build's signature ends (#450); none without the Shortcut token and its owner. */
  getAppSignature(): AppSignatureNotifier | undefined {
    return this.appSignature;
  }
}

/** The owner of the Shortcut token by the rules AppConfig checks at start (FT-155); null turns the Apple Pay note off. */
function shortcutOwnerFromEnv(): string | null {
  return applePaySilenceOwner(shortcutCaptureAccess(
    { token: process.env.SHORTCUT_CAPTURE_TOKEN, owner: process.env.SHORTCUT_CAPTURE_OWNER },
    { production: AppConfig.NODE_ENV === 'production', access: AppConfig.TELEGRAM_ACCESS }
  ));
}

/** The days with an Apple Pay record (FT-176), not deleted. */
function applePayPayments(transactionModule: TransactionModule): ApplePayPayments {
  return {
    paymentDays: async (userId, from, to) => {
      const records = await transactionModule.getRepository().getByUserIdAndDateRange(userId, from, to);
      return [...new Set(records.filter(record => record.source === APPLE_PAY_SOURCE).map(record => record.date))];
    },
  };
}

function summaryNumbers(transactionModule: TransactionModule): SummaryNumbers {
  return {
    periodTotals: (userId, from, to) => transactionModule.getPeriodTotalsUseCase().forPeriod(userId, from, to),
    monthExpenses: async (userId, today, options = {}) => {
      const result = await transactionModule.getMonthAnalyticsUseCase().execute({
        userId, query: { type: 'expense' }, today, throughToday: options.throughToday,
      });
      if (!result.success) throw result.error;
      return result.data;
    },
    firstRecordDate: userId => transactionModule.getRepository().findFirstRecordDate(userId),
  };
}

/**
 * The users and their settings, of those allowed in (FT-153). A row's Telegram id is read as the list reads one
 * (`telegramIdOf`, #255): `0597843119` is the listed `597843119`, as the notifier then writes to it. A row with no
 * Telegram id passes only an open list, and the notifier drops it. Every recipient is on Tashkent's clock
 * (DEFAULT_TIME_ZONE): users.timezone is written by nobody since #274 and read by nobody since #275.
 */
async function allowedUsers(userModule: UserModule, access: TelegramAccess) {
  return (await userModule.listUsersWithSettings()).filter(({ user }) => access.allows(telegramIdOf(user.telegramId)));
}

function summaryRecipients(userModule: UserModule, access: TelegramAccess): RecipientSource {
  return {
    list: async () => (await allowedUsers(userModule, access)).map(({ user, settings }) => ({
      userId: user.id,
      telegramId: user.telegramId,
      timeZone: DEFAULT_TIME_ZONE,
      joinedAt: user.createdAt,
      dailySummaryEnabled: settings.dailySummaryEnabled,
      dailySummaryTime: settings.dailySummaryTime,
    })),
  };
}

function reminderRecipients(userModule: UserModule, access: TelegramAccess): ReminderRecipientSource {
  return {
    list: async () => (await allowedUsers(userModule, access)).map(({ user, settings }) => ({
      userId: user.id,
      telegramId: user.telegramId,
      timeZone: DEFAULT_TIME_ZONE,
      auditEnabled: settings.auditEnabled,
      auditTime: settings.auditTime,
      goalAlertsEnabled: settings.goalAlertsEnabled,
    })),
  };
}

/** The owner of the Shortcut token, if allowed in; its Telegram id is read by the rule of the list (#255). */
function applePaySilenceRecipients(userModule: UserModule, access: TelegramAccess, owner: string): ApplePaySilenceRecipientSource {
  return {
    list: async () => (await allowedUsers(userModule, access))
      .filter(({ user }) => telegramIdOf(user.telegramId) === owner)
      .map(({ user, settings }) => ({
        userId: user.id,
        telegramId: user.telegramId,
        timeZone: DEFAULT_TIME_ZONE,
        dailySummaryTime: settings.dailySummaryTime,
      })),
  };
}

/**
 * The owner of the Shortcut token with the signature date its iOS app last sent (#450), if allowed in. The date is kept
 * only for the token's owner anyway; the filter keeps a date left from an owner before.
 */
function appSignatureRecipients(userModule: UserModule, access: TelegramAccess, owner: string): AppSignatureRecipientSource {
  return {
    list: async () => (await userModule.listAppSignatures())
      .filter(({ user }) => telegramIdOf(user.telegramId) === owner && access.allows(owner))
      .map(({ user, expiresAt }) => ({ userId: user.id, telegramId: user.telegramId, timeZone: DEFAULT_TIME_ZONE, expiresAt })),
  };
}

function data<T>(result: Result<T>): T {
  if (!result.success) throw result.error;
  return result.data;
}

/** The goals and audits of FT-131 as the reminders read and answer them. */
function reminderSources(auditModule: AuditModule): ReminderSources {
  const answered = (goal: Pick<GoalView, 'name' | 'serviceKind' | 'monthlyMinor'>) => ({
    name: goal.name,
    serviceKind: goal.serviceKind ?? ('subscription' as const),
    monthlyMinor: goal.monthlyMinor,
  });
  /** A goal that is not the user's or is gone answers null; any other failure is thrown. */
  const orGone = <T>(result: Result<T>): T | null => (!result.success && result.error instanceof NotFoundError ? null : data(result));

  return {
    audit: async (userId, today) => {
      const audit = data(await auditModule.getCurrentAuditUseCase().execute({ userId, today }));
      return { month: audit.month, state: audit.state, left: audit.summary.left };
    },
    goals: async (userId, today) => {
      const { limits, subscriptions } = data(await auditModule.getListGoalRemindersUseCase().execute({ userId, today }));
      return {
        limits: limits.map(goal => ({ id: goal.id, name: goal.name, spentMinor: goal.spentMinor, limitMinor: goal.periodLimitMinor, endsOn: goal.endsOn })),
        subscriptions: subscriptions.flatMap(goal => {
          const charge = goal.subscription;
          if (!charge?.nextChargeOn || charge.chargeMinor === null) return [];
          return [{ id: goal.id, name: goal.name, serviceKind: goal.serviceKind ?? 'subscription', chargeOn: charge.nextChargeOn, chargeMinor: charge.chargeMinor }];
        }),
      };
    },
    answerSubscription: async (userId, goalId, answer, today) => {
      if (answer === 'keep') {
        const kept = orGone(await auditModule.getKeepSubscriptionUseCase().execute({ userId, goalId }));
        return kept && answered(kept);
      }
      const goal = orGone(await auditModule.getUpdateGoalUseCase().execute({ userId, goalId, body: { subscription: 'cancelled' }, today }));
      return goal && answered(goal);
    },
  };
}
