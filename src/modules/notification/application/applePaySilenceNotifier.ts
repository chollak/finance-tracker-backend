import { getLogger, LogCategory } from '../../../shared/application/logging';
import { ApplePayPayments, ApplePaySilenceNotice, applePaySilenceSince, applePaySilenceWindow } from '../domain/applePaySilence';
import { LocalClock, localClock } from '../domain/dailySummary';
import { NotificationKind, NotificationLogRepository } from '../domain/notificationLog';
import { NoticeNotSentError } from '../domain/noticeNotSent';
import { isCatchUpTime, lastDayToSend } from '../domain/noticeWindow';
import { SentNotice } from './dailySummaryNotifier';
import { TakenNotice, claimOrTake, closeExpired, leaveNotSent, logLateAttempt, takeOpen } from './noticeAttempts';
import { withTelegramChat } from './telegramChat';
import { SchedulerOptions, Ticker } from './ticker';

const logger = getLogger(LogCategory.TELEGRAM);

const KIND: NotificationKind = 'apple_pay_silence';
const KINDS: readonly NotificationKind[] = [KIND];

/** The owner of the Shortcut token (SHORTCUT_CAPTURE_OWNER), told at the time of the daily summary. */
export interface ApplePaySilenceRecipient {
  userId: string;
  /** The private chat with the bot has the user's Telegram id. */
  telegramId: string;
  timeZone: string | undefined;
  /** The daily summary's time, HH:MM: the note comes with it. */
  dailySummaryTime: string;
}

export interface ApplePaySilenceRecipientSource {
  list(): Promise<ApplePaySilenceRecipient[]>;
}

/** Draws the note and sends it to the owner's chat; implemented by the bot. */
export interface ApplePaySilenceSender {
  send(recipient: ApplePaySilenceRecipient, notice: ApplePaySilenceNotice): Promise<SentNotice>;
}

/** `retry` — the note never left the machine: it waits as `not_sent`, the next tick sends it (FT-144, FT-164). */
export type ApplePaySilenceOutcome = 'sent' | 'failed' | 'retry';

export interface ApplePaySilenceTickResult {
  userId: string;
  /** The day of the last payment before the silence: the period of the note. */
  period: string;
  outcome: ApplePaySilenceOutcome;
}

/**
 * «Два дня нет оплат Apple Pay» (#451): looked at every minute in the bot's process next to the daily summary, for the
 * owner of the Shortcut token only — the module builds it only when the token and its owner are set. From the daily
 * summary's time on the owner's clock (whether the summary is on or not: the note is about lost records, not a summary),
 * the Apple Pay records of the last 17 days are read once a day; a silence (`applePaySilenceSince`) is told once, under
 * the day of the last payment, claimed in `notifications_log` before it is sent — a second tick, a restart or a second
 * process never sends it twice.
 *
 * Delivery as for the other notices (FT-164): a note that never left the machine waits as `not_sent` and is tried every
 * minute, the next day too while the silence lasts — from 08:00 then, as «Итоги за вчера», not from the summary's time:
 * a note about lost records is of more use in the morning (#458) — then is kept failed with the reason. The morning
 * only takes back a note that did not leave; a new silence is still told from the summary's time. A day the bot was not running
 * leaves no trace (unlike FT-173's subscription and audit): the silence is not about a day, so the first tick after the
 * start tells it if it still lasts.
 */
export class ApplePaySilenceNotifier {
  /** The day each owner was looked at in this process: the silence can end during a day, not begin. */
  private handled = new Map<string, string>();
  /** The day each owner was looked at in this process's morning, before the summary's time (#458). */
  private morningChecked = new Map<string, string>();
  /** The day each owner's overdue notes were closed on in this process: once a day is enough. */
  private closed = new Map<string, string>();
  private ticker = new Ticker('Apple Pay silence');

  constructor(
    private log: NotificationLogRepository,
    private recipients: ApplePaySilenceRecipientSource,
    private payments: ApplePayPayments,
    private now: () => Date = () => new Date()
  ) {}

  /** Looks at the owner's clock once and sends the note when it is due. */
  async tick(sender: ApplePaySilenceSender): Promise<ApplePaySilenceTickResult[]> {
    const now = this.now();
    const results: ApplePaySilenceTickResult[] = [];
    for (const listed of await this.recipients.list()) {
      // Only a chat the bot can write to, by the rule of ALLOWED_TELEGRAM_IDS (#255): not a dev id
      const recipient = withTelegramChat(listed);
      if (recipient === null) continue;
      const clock = localClock(now, recipient.timeZone);
      try {
        const result = await this.forRecipient(recipient, clock, sender);
        if (result) results.push(result);
      } catch (error) {
        // Nothing was claimed for what failed to be read: the next tick tries again
        logger.error('Apple Pay silence check failed before it was claimed', error as Error, { userId: recipient.userId, day: clock.date });
      }
    }
    return results;
  }

  /** Ticks now (or `firstTickInMs` later) and then every minute; one tick at a time. */
  start(sender: ApplePaySilenceSender, options: SchedulerOptions = {}): void {
    this.ticker.start(() => this.tick(sender), options);
  }

  /** No more ticks; a tick already running finishes. `start` again resumes. */
  stop(): void {
    this.ticker.stop();
  }

  private async forRecipient(
    recipient: ApplePaySilenceRecipient,
    clock: LocalClock,
    sender: ApplePaySilenceSender
  ): Promise<ApplePaySilenceTickResult | null> {
    const { userId } = recipient;
    await this.closeOverdue(userId, clock.date);
    // Before the summary's time only the morning (#458): a note that did not leave yesterday, taken back, never a new one
    const morning = clock.time < recipient.dailySummaryTime;
    if (morning && !isCatchUpTime(clock.time)) return null;
    const checked = morning ? this.morningChecked : this.handled;
    if (checked.get(userId) === clock.date) return null;

    const { from, to } = applePaySilenceWindow(clock.date);
    const period = applePaySilenceSince(await this.payments.paymentDays(userId, from, to), clock.date);
    const taken = period ? await this.take(userId, period, clock.date, morning) : null;
    const outcome = period && taken ? await this.deliver(taken, recipient, period, sender) : null;
    // A note that never left is not handled: the next tick takes it again (FT-144, FT-164)
    if (outcome !== 'retry') checked.set(userId, clock.date);
    return period && outcome ? { userId, period, outcome } : null;
  }

  /** In the morning only a note still `not_sent` is taken back; from the summary's time a new one is claimed too. */
  private async take(userId: string, period: string, today: string, morning: boolean): Promise<TakenNotice | null> {
    if (morning) return takeOpen(this.log, await this.log.find(userId, KIND, period), today);
    return claimOrTake(this.log, { userId, kind: KIND, period, today, sendUntil: lastDayToSend(KIND, today) });
  }

  /** Once a day on the owner's clock: the notes that did not leave before their last day ended are kept failed (FT-164). */
  private async closeOverdue(userId: string, today: string): Promise<void> {
    if (this.closed.get(userId) === today) return;
    await closeExpired(this.log, userId, KINDS, today);
    this.closed.set(userId, today);
  }

  private async deliver(
    taken: TakenNotice,
    recipient: ApplePaySilenceRecipient,
    period: string,
    sender: ApplePaySilenceSender
  ): Promise<ApplePaySilenceOutcome> {
    const { userId } = recipient;
    try {
      const sent = await sender.send(recipient, { kind: 'apple_pay_silence', lastPaymentDay: period });
      await this.log.update(taken.id, { status: 'sent', chatId: sent.chatId, messageId: sent.messageId });
      logLateAttempt('Apple Pay silence note', taken.attempt, { userId, period });
      return 'sent';
    } catch (error) {
      if (error instanceof NoticeNotSentError) {
        // Not kept for another attempt: the row stays `sending`, at most once, so it is not tried again
        if (!(await leaveNotSent(this.log, taken.id, error.reason))) return 'failed';
        logger.warn('Apple Pay silence note did not leave, trying again next minute', { userId, period, attempt: taken.attempt, error: error.reason });
        return 'retry';
      }
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('Apple Pay silence note not sent', { userId, period, attempt: taken.attempt, error: message });
      await this.log.update(taken.id, { status: 'failed', error: message.slice(0, 500) }).catch(() => undefined);
      return 'failed';
    }
  }
}
