import { addDaysToDateOnly } from '../../../shared/domain/dates/dateOnly';
import { ShortcutCaptureAccess } from '../../../shared/domain/access/shortcutCaptureAccess';

/**
 * «Два дня нет оплат Apple Pay» (#451): the iPhone automation that sends card payments (FT-176) may fall silent — the
 * app's signature expired (#450), the «Сумма» binding broke (#398), iOS switched the automation off — and a gap is
 * otherwise noticed weeks later. The owner of the Shortcut token is told the same day: no Apple Pay payment for
 * `silentDays` full days and today so far, while in the `historyDays` before them there were payments on most days.
 * The thresholds are rules, not settings.
 */
export const APPLE_PAY_SILENCE_RULES = {
  /** Full days with no payment before today: today is not over yet, so it only cancels the silence. */
  silentDays: 2,
  /** The days before the silence the habit is read from. */
  historyDays: 14,
  /** Of them, days with at least one payment: most of them — 8 of 14. */
  activeDaysAtLeast: 8,
} as const;

/** The days whose payments the rule reads on `today`, both included: the history, the silence and today. */
export function applePaySilenceWindow(today: string): { from: string; to: string } {
  const { silentDays, historyDays } = APPLE_PAY_SILENCE_RULES;
  return { from: addDaysToDateOnly(today, -(silentDays + historyDays)), to: today };
}

/**
 * The day of the last payment before the silence, or null when there is no silence to tell of. `paymentDays` are the
 * days (YYYY-MM-DD) with an Apple Pay record in the window. The day names the silence: while it lasts it stays the
 * same, so it is told once; payments that come back and stop again end on another day — a new silence.
 */
export function applePaySilenceSince(paymentDays: readonly string[], today: string): string | null {
  const { silentDays, activeDaysAtLeast } = APPLE_PAY_SILENCE_RULES;
  const silenceFrom = addDaysToDateOnly(today, -silentDays);
  const { from } = applePaySilenceWindow(today);
  const days = new Set(paymentDays);
  if ([...days].some(day => day >= silenceFrom)) return null;
  const history = [...days].filter(day => day >= from && day < silenceFrom).sort();
  if (history.length < activeDaysAtLeast) return null;
  return history[history.length - 1];
}

/** What the rule reads in the transaction module: the days with an Apple Pay record from `from` to `to`, both included. */
export interface ApplePayPayments {
  paymentDays(userId: string, from: string, to: string): Promise<string[]>;
}

/** What the note says; the bot draws it. */
export interface ApplePaySilenceNotice {
  kind: 'apple_pay_silence';
  /** The last day with a payment, YYYY-MM-DD. */
  lastPaymentDay: string;
}

/**
 * Who is told: the owner of the Shortcut token (SHORTCUT_CAPTURE_OWNER), only when the token is set with its owner and
 * the setting has no problems (FT-155). Outside production the token may work without an owner — a header names one —
 * and then nobody is told: the rule is off.
 */
export function applePaySilenceOwner(setting: Pick<ShortcutCaptureAccess, 'token' | 'owner' | 'enabled'>): string | null {
  return setting.enabled && setting.token !== '' ? setting.owner : null;
}
