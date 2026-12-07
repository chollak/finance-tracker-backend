import type { CaptureAckAction, CaptureReviewReason, QuickCaptureResult } from './types';

export type CaptureFeedbackTone = 'success' | 'warning' | 'info';

export interface CaptureFeedback {
  tone: CaptureFeedbackTone;
  /** Server ack title — the same words Telegram shows for the same capture. */
  title: string;
  description?: string;
  /**
   * Server ack `details` — the secondary line (date, "Не входит в расходы").
   */
  details?: string;
  savedTransactionCount: number;
  /** True only when the pipeline actually wrote something. `no_transaction` never claims a save. */
  didPersist: boolean;
  needsAttention: boolean;
  reviewReasons: CaptureReviewReason[];
  /**
   * Ack hints (`edit`/`delete`/`review`), carried as the server sent them. The webapp does not act on them:
   * since FT-114 the review screen (`CaptureReview`) is where a captured record is checked and changed.
   */
  actions: CaptureAckAction[];
}

/**
 * Turns a QuickCaptureResult into the honest UI feedback for it.
 *
 * Everything in `transactions` is already in the database by the time the response
 * arrives, so `needs_review` means "correct a saved row", not "confirm a draft".
 */
export function toCaptureFeedback(result: QuickCaptureResult): CaptureFeedback {
  const savedTransactionCount = result.transactions.length;
  // A transfer between own accounts (#763) moved money: the balances are stale too
  const didPersist = savedTransactionCount > 0 || (result.transfers?.length ?? 0) > 0;

  const tone: CaptureFeedbackTone =
    result.status === 'saved' ? 'success' : result.status === 'needs_review' ? 'warning' : 'info';

  return {
    tone,
    title: result.ack.title,
    description: result.ack.summary || undefined,
    details: result.ack.details || undefined,
    savedTransactionCount,
    didPersist,
    needsAttention: result.status === 'needs_review',
    reviewReasons: result.review.reasons,
    actions: result.ack.actions,
  };
}
