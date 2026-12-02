import { addDaysToDateOnly } from '../../../shared/domain/dates/dateOnly';
import { LocalClock, localClock } from './dailySummary';

/**
 * «Подпись Kapelka на iPhone истекает завтра» (#450): the iOS build signed with a free Apple ID lives 7 days, then it
 * does not start and Apple Pay payments are lost (#449). The app sends when its signature ends (`app_signatures`); the
 * owner of the Shortcut token is told the day before, once per date — a new build is a new date.
 */
export const APP_SIGNATURE_REMINDER_RULES = {
  /** On the day before, from this time on the owner's clock: the re-signing needs the Mac, so not at night. */
  from: '10:00',
} as const;

/** The day (YYYY-MM-DD, the owner's clock) the reminder goes out on: the day before the signature ends. */
export function appSignatureReminderDay(expiresAt: Date, timeZone: string | undefined): string {
  return addDaysToDateOnly(localClock(expiresAt, timeZone).date, -1);
}

/** The reminder is due now: its day on the owner's clock, from the morning, the signature not over yet. */
export function isAppSignatureReminderDue(expiresAt: Date, now: Date, clock: LocalClock, timeZone: string | undefined): boolean {
  return expiresAt > now && clock.date === appSignatureReminderDay(expiresAt, timeZone) && clock.time >= APP_SIGNATURE_REMINDER_RULES.from;
}

/** What the reminder says; the bot draws it. */
export interface AppSignatureNotice {
  kind: 'app_signature';
  /** When the signature ends, HH:MM on the owner's clock — «завтра в 15:15». */
  time: string;
}
