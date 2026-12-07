import { CapturedTransfer } from '../../../../modules/voiceProcessing/domain/processedTransaction';
import { amountWithUnit, escapeHtml } from './recordMessage';

/** What the bot needs of a transfer a phrase made (#763). */
export type TransferView = Pick<CapturedTransfer, 'id' | 'fromAccount' | 'toAccount' | 'amountMinor' | 'currency'>;

/**
 * «Перевёл: Карта → Наличные · 200 000 сум», «Не входит в расходы» under it — or, after «Отменить», that it is
 * cancelled. HTML: the account names are the user's.
 */
export function formatTransferMessage(transfer: TransferView, cancelled = false): string {
  const line = `${escapeHtml(transfer.fromAccount)} → ${escapeHtml(transfer.toAccount)} · ${amountWithUnit(transfer.amountMinor, transfer.currency)}`;
  return cancelled
    ? `Перевод отменён: ${line}`
    : `<b>Перевёл</b>: ${line}\nМежду вашими счетами — не входит в расходы.`;
}

export const TRANSFER_UNDO = 'move_undo';
export const TRANSFER_REDO = 'move_redo';

/** «Отменить» under a transfer made, «Вернуть» under one cancelled. */
export function transferKeyboard(moveId: string, cancelled = false) {
  return {
    inline_keyboard: [[
      cancelled
        ? { text: 'Вернуть', callback_data: `${TRANSFER_REDO}:${moveId}` }
        : { text: 'Отменить', callback_data: `${TRANSFER_UNDO}:${moveId}` },
    ]],
  };
}
