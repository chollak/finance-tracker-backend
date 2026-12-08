/**
 * Haptics of the Mini App (#835): one table, the same events as the iOS app (`ios/Kapelka/UI/Haptics.swift`, FT-251)
 * and Telegram's own controls. A component names what happened, never a vibration; the table chooses how it feels.
 * Telegram's `HapticFeedback` (Bot API 6.1+) on a phone; nothing in a browser, on desktop or in an older Telegram.
 */

export type HapticKind =
  /** A record written: phrase, manual entry, chip — and only when it was written. */
  | 'saved'
  /** Written, but asks to look: «?» on a guessed category, a total over the usual. */
  | 'attention'
  /** Nothing written: the request failed. */
  | 'failed'
  /** A record deleted: the toast offers «Отменить». */
  | 'deleted'
  /** A choice moved: segment, chip, switch, category, day. */
  | 'selection'
  /** The screen's main button or a key of the keypad. */
  | 'press';

type Play = (feedback: TelegramHaptics) => void;

interface TelegramHaptics {
  impactOccurred(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'): void;
  notificationOccurred(type: 'error' | 'success' | 'warning'): void;
  selectionChanged(): void;
}

/** What each event plays. Exported for the test: the table is the contract with iOS. */
export const HAPTIC_TABLE: Record<HapticKind, Play> = {
  saved: (feedback) => feedback.notificationOccurred('success'),
  attention: (feedback) => feedback.notificationOccurred('warning'),
  failed: (feedback) => feedback.notificationOccurred('error'),
  deleted: (feedback) => feedback.notificationOccurred('warning'),
  selection: (feedback) => feedback.selectionChanged(),
  press: (feedback) => feedback.impactOccurred('light'),
};

function telegramHaptics(): TelegramHaptics | null {
  const webApp = typeof window === 'undefined' ? undefined : window.Telegram?.WebApp;
  if (!webApp?.HapticFeedback) return null;
  // Below 6.1 the call only writes «not supported» into the console
  if (webApp.isVersionAtLeast && !webApp.isVersionAtLeast('6.1')) return null;
  return webApp.HapticFeedback;
}

/** Plays the haptic of `kind`; silently nothing where there are no haptics. Never throws. */
export function haptic(kind: HapticKind): void {
  const feedback = telegramHaptics();
  if (!feedback) return;
  try {
    HAPTIC_TABLE[kind](feedback);
  } catch {
    // A haptic is never worth a failed press
  }
}
