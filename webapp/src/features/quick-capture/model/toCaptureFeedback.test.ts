import { describe, it, expect } from 'vitest';

import { toCaptureFeedback } from './toCaptureFeedback';
import { validateCaptureText, MAX_CAPTURE_TEXT_LENGTH } from './validateCaptureText';
import type { QuickCaptureResult } from './types';

// The Mini App must report exactly what POST /api/quick-capture did — everything in
// `transactions` is already persisted, `no_transaction` wrote nothing, and the
// Russian wording comes from the server `ack` so Telegram and the Mini App confirm a
// capture with the same words (docs/QUICK_CAPTURE_API.md).
function result(overrides: Partial<QuickCaptureResult> = {}): QuickCaptureResult {
  return {
    status: 'saved',
    text: 'такси 18к',
    source: 'miniapp',
    transactions: [],
    ack: { title: 'Записал', summary: 'Такси · 18 000 сум · Транспорт', actions: ['edit', 'delete'] },
    review: { reasons: [] },
    ...overrides,
  };
}

const savedTransaction: QuickCaptureResult['transactions'][number] = {
  id: 'tx-1',
  amount: 18000,
  type: 'expense',
  semanticType: 'expense',
  category: 'transport',
  description: 'такси',
  merchant: 'такси',
  date: '2026-09-02',
  confidence: 1,
  needsReview: false,
  countsAsRealExpense: true,
};

describe('toCaptureFeedback', () => {
  it('a saved capture persisted and needs nothing', () => {
    expect(toCaptureFeedback(result({ transactions: [savedTransaction] }))).toEqual({ didPersist: true, needsAttention: false });
  });

  it('a needs_review capture is saved but requires attention', () => {
    const feedback = toCaptureFeedback(
      result({
        status: 'needs_review',
        text: 'перевел 500к',
        transactions: [{ ...savedTransaction, id: 'tx-review', needsReview: true }],
        review: { reasons: ['transaction_needs_review'] },
      })
    );

    expect(feedback).toEqual({ didPersist: true, needsAttention: true });
  });

  it('never claims a save when nothing was recognized', () => {
    const feedback = toCaptureFeedback(
      result({
        status: 'no_transaction',
        text: 'привет',
        ack: { title: 'Не нашёл операцию', summary: 'Не удалось распознать сумму или операцию', actions: [] },
      })
    );

    expect(feedback).toEqual({ didPersist: false, needsAttention: false });
  });

  it('a transfer between own accounts persisted, with no record written (#763)', () => {
    const transfers = [{ id: 'mv-1' }] as unknown as NonNullable<Parameters<typeof toCaptureFeedback>[0]['transfers']>;
    expect(toCaptureFeedback(result({ transactions: [], transfers })).didPersist).toBe(true);
  });
});

describe('validateCaptureText', () => {
  it('trims the text the way the server echoes it back', () => {
    expect(validateCaptureText('  такси 18к  ')).toEqual({ ok: true, text: 'такси 18к' });
  });

  it('rejects blank input before checking length', () => {
    expect(validateCaptureText('')).toEqual({ ok: false, reason: 'empty' });
    expect(validateCaptureText('   \n ')).toEqual({ ok: false, reason: 'empty' });
    // Whitespace-only text over the limit is still "empty" — same order as the route handler.
    expect(validateCaptureText(' '.repeat(MAX_CAPTURE_TEXT_LENGTH + 1))).toEqual({
      ok: false,
      reason: 'empty',
    });
  });

  it('measures length on the raw string, before trimming', () => {
    expect(validateCaptureText('a'.repeat(MAX_CAPTURE_TEXT_LENGTH))).toEqual({
      ok: true,
      text: 'a'.repeat(MAX_CAPTURE_TEXT_LENGTH),
    });
    // 2000 non-space chars padded to 2002 raw characters: the server rejects this.
    expect(validateCaptureText(` ${'a'.repeat(MAX_CAPTURE_TEXT_LENGTH)} `)).toEqual({
      ok: false,
      reason: 'too_long',
    });
  });
});
