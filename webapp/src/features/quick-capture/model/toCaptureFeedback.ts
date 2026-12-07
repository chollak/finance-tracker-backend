import type { QuickCaptureResult } from './types';

/**
 * What a capture's answer means for the app (#623): whether anything was written, and whether it waits for a check.
 * The words on screen come from the review screen (`CaptureReview`, FT-114) and the server's ack shown by the bot —
 * the webapp reads no title or summary from here.
 */
export interface CaptureFeedback {
  /** True only when the pipeline actually wrote something. `no_transaction` never claims a save. */
  didPersist: boolean;
  /** Saved, but «Нужно проверить» (`needs_review`): a warning haptic instead of a success. */
  needsAttention: boolean;
}

/**
 * Turns a QuickCaptureResult into what the app does about it.
 *
 * Everything in `transactions` is already in the database by the time the response
 * arrives, so `needs_review` means "correct a saved row", not "confirm a draft".
 */
export function toCaptureFeedback(result: QuickCaptureResult): CaptureFeedback {
  // A transfer between own accounts (#763) moved money: the balances are stale too
  const didPersist = result.transactions.length > 0 || (result.transfers?.length ?? 0) > 0;
  return { didPersist, needsAttention: result.status === 'needs_review' };
}
