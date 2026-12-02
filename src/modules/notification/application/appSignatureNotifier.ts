import { randomUUID } from 'crypto';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { addDaysToDateOnly } from '../../../shared/domain/dates/dateOnly';
import { AppSignatureNotice, appSignatureReminderDay, isAppSignatureReminderDue } from '../domain/appSignatureReminder';
import { localClock } from '../domain/dailySummary';
import { NotificationKind, NotificationLogRepository } from '../domain/notificationLog';
import { NoticeNotSentError } from '../domain/noticeNotSent';
import { lastDayToSend } from '../domain/noticeWindow';
import { SentNotice } from './dailySummaryNotifier';
import { TakenNotice, claimOrTake, closeExpired, leaveNotSent, logLateAttempt } from './noticeAttempts';
import { withTelegramChat } from './telegramChat';
import { SchedulerOptions, Ticker } from './ticker';

const logger = getLogger(LogCategory.TELEGRAM);

const KIND: NotificationKind = 'app_signature';
const KINDS: readonly NotificationKind[] = [KIND];

/** The owner of the Shortcut token with the signature date the iOS app last sent (#450). */
export interface AppSignatureRecipient {
  userId: string;
  /** The private chat with the bot has the user's Telegram id. */
  telegramId: string;
  timeZone: string | undefined;
  /** When the signature ends, ISO 8601. */
  expiresAt: string;
}

export interface AppSignatureRecipientSource {
  list(): Promise<AppSignatureRecipient[]>;
}

/** Draws the reminder and sends it to the owner's chat; implemented by the bot. */
export interface AppSignatureSender {
  send(recipient: AppSignatureRecipient, notice: AppSignatureNotice): Promise<SentNotice>;
}

/** `retry` — the reminder never left the machine: it waits as `not_sent`, the next tick sends it (FT-144, FT-164). */
export type AppSignatureOutcome = 'sent' | 'failed' | 'retry';

export interface AppSignatureTickResult {
  userId: string;
  /** The signature's end, ISO 8601: the period of the reminder — once per date. */
  period: string;
  outcome: AppSignatureOutcome;
}

/**
 * «Подпись Kapelka на iPhone истекает завтра в …» (#450): looked at every minute in the bot's process next to the daily
 * summary, for the owner of the Shortcut token only — the module builds it only when the token and its owner are set.
 * On the day before the signature ends, from 10:00 on the owner's clock, the reminder is claimed in `notifications_log`
 * under the date it is about, then sent: a second tick, a restart or a second process never sends it twice, and a new
 * build — a new date — is told again.
 *
 * Delivery as for the other notices: a reminder that never left the machine waits as `not_sent` and is tried every
 * minute until its day ends (it says «завтра»), then is kept failed with the reason (FT-164). A reminder day the bot was
 * not running keeps a failed row «не ушло: ни одной попытки» the next day, and nothing is sent late (FT-173).
 */
export class AppSignatureNotifier {
  /** Reminders settled in this process: a tick does not ask the log about them again. */
  private settled = new Set<string>();
  /** The day each owner's overdue reminders were closed on in this process: once a day is enough. */
  private closed = new Map<string, string>();
  private ticker = new Ticker('App signature');

  constructor(
    private log: NotificationLogRepository,
    private recipients: AppSignatureRecipientSource,
    private now: () => Date = () => new Date()
  ) {}

  /** Looks at the owner's clock once and sends the reminder when it is due. */
  async tick(sender: AppSignatureSender): Promise<AppSignatureTickResult[]> {
    const now = this.now();
    const results: AppSignatureTickResult[] = [];
    for (const listed of await this.recipients.list()) {
      // Only a chat the bot can write to, by the rule of ALLOWED_TELEGRAM_IDS (#255): not a dev id
      const recipient = withTelegramChat(listed);
      if (recipient === null) continue;
      const today = localClock(now, recipient.timeZone).date;
      try {
        await this.closeOverdue(recipient, today);
        const result = await this.forRecipient(recipient, now, sender);
        if (result) results.push(result);
      } catch (error) {
        // Nothing was claimed for what failed to be read: the next tick tries again
        logger.error('App signature reminder failed before it was claimed', error as Error, { userId: recipient.userId, day: today });
      }
    }
    return results;
  }

  /** Ticks now (or `firstTickInMs` later) and then every minute; one tick at a time. */
  start(sender: AppSignatureSender, options: SchedulerOptions = {}): void {
    this.ticker.start(() => this.tick(sender), options);
  }

  /** No more ticks; a tick already running finishes. `start` again resumes. */
  stop(): void {
    this.ticker.stop();
  }

  private async forRecipient(recipient: AppSignatureRecipient, now: Date, sender: AppSignatureSender): Promise<AppSignatureTickResult | null> {
    const { userId, expiresAt, timeZone } = recipient;
    const key = `${userId}|${expiresAt}`;
    const clock = localClock(now, timeZone);
    const ends = new Date(expiresAt);
    if (this.settled.has(key) || !isAppSignatureReminderDue(ends, now, clock, timeZone)) return null;

    const taken = await claimOrTake(this.log, { userId, kind: KIND, period: expiresAt, today: clock.date, sendUntil: lastDayToSend(KIND, clock.date) });
    if (!taken) {
      this.settled.add(key);
      return null;
    }
    const notice: AppSignatureNotice = { kind: 'app_signature', time: localClock(ends, timeZone).time };
    const outcome = await this.deliver(taken, recipient, notice, sender);
    // A reminder that never left is not settled: the next tick takes it again (FT-144, FT-164)
    if (outcome !== 'retry') this.settled.add(key);
    return { userId, period: expiresAt, outcome };
  }

  /**
   * Once a day on the owner's clock: yesterday's reminder no tick got to keeps a trace (FT-173), and a reminder that did
   * not leave before its day ended is kept failed with the reason (FT-164).
   */
  private async closeOverdue(recipient: AppSignatureRecipient, today: string): Promise<void> {
    const { userId, expiresAt, timeZone } = recipient;
    if (this.closed.get(userId) === today) return;
    const yesterday = addDaysToDateOnly(today, -1);
    if (appSignatureReminderDay(new Date(expiresAt), timeZone) === yesterday && !(await this.log.find(userId, KIND, expiresAt))) {
      // Claimed twice by two ticks — one row; `closeExpired` keeps it failed «не ушло: ни одной попытки»
      await this.log.claim({ id: randomUUID(), userId, kind: KIND, period: expiresAt, sendUntil: yesterday, waiting: true });
      logger.warn('App signature reminder day passed with the bot not running, kept as failed', { userId, period: expiresAt });
    }
    await closeExpired(this.log, userId, KINDS, today);
    this.closed.set(userId, today);
  }

  private async deliver(
    taken: TakenNotice,
    recipient: AppSignatureRecipient,
    notice: AppSignatureNotice,
    sender: AppSignatureSender
  ): Promise<AppSignatureOutcome> {
    const { userId, expiresAt: period } = recipient;
    try {
      const sent = await sender.send(recipient, notice);
      await this.log.update(taken.id, { status: 'sent', chatId: sent.chatId, messageId: sent.messageId });
      logLateAttempt('App signature reminder', taken.attempt, { userId, period });
      return 'sent';
    } catch (error) {
      if (error instanceof NoticeNotSentError) {
        // Not kept for another attempt: the row stays `sending`, at most once, so it is not tried again
        if (!(await leaveNotSent(this.log, taken.id, error.reason))) return 'failed';
        logger.warn('App signature reminder did not leave, trying again next minute', { userId, period, attempt: taken.attempt, error: error.reason });
        return 'retry';
      }
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('App signature reminder not sent', { userId, period, attempt: taken.attempt, error: message });
      await this.log.update(taken.id, { status: 'failed', error: message.slice(0, 500) }).catch(() => undefined);
      return 'failed';
    }
  }
}
