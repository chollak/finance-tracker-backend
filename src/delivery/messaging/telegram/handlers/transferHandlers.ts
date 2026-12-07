import { Telegraf } from 'telegraf';
import { BotContext } from '../types';
import { RU } from '../i18n/ru';
import { botUserId } from '../utils/userCategories';
import { CapturedTransfer } from '../../../../modules/voiceProcessing/domain/processedTransaction';
import { TRANSFER_REDO, TRANSFER_UNDO, TransferView, formatTransferMessage, transferKeyboard } from '../formatters/transferMessage';
import { createLogger, LogCategory } from '../../../../shared/infrastructure/logging';

const logger = createLogger(LogCategory.TELEGRAM);

/** A message for every transfer a phrase made (#763), with «Отменить». A repeat of the phrase shows it again. */
export async function sendTransferMessages(ctx: BotContext, transfers: readonly CapturedTransfer[] | undefined): Promise<void> {
  for (const transfer of transfers ?? []) {
    await ctx.reply(formatTransferMessage(transfer), { parse_mode: 'HTML', reply_markup: transferKeyboard(transfer.id) });
  }
}

/** «Отменить» and «Вернуть» under a transfer a phrase made (#763): the move is deleted softly and brought back. */
export function registerTransferHandlers(bot: Telegraf<BotContext>): void {
  bot.action(new RegExp(`^${TRANSFER_UNDO}:(.+)$`), ctx => setCancelled(ctx, true));
  bot.action(new RegExp(`^${TRANSFER_REDO}:(.+)$`), ctx => setCancelled(ctx, false));
}

async function setCancelled(ctx: BotContext, cancelled: boolean): Promise<void> {
  const moveId = (ctx as unknown as { match?: RegExpMatchArray }).match?.[1];
  const accounts = ctx.modules.accountModule;
  try {
    if (!moveId || !accounts) {
      await answer(ctx, RU.errors.generic);
      return;
    }
    const userId = await botUserId(ctx);
    const result = await accounts.getSetMoveDeletedUseCase().execute({ userId, moveId, deleted: cancelled });
    if (!result.success) {
      await answer(ctx, RU.errors.staleButton);
      return;
    }
    const move = result.data;
    const own = await accounts.getBook().listForUser(userId);
    const from = own.find(account => account.id === move.fromAccountId);
    const to = own.find(account => account.id === move.toAccountId);
    const view: TransferView = {
      id: move.id,
      fromAccount: from?.name ?? '—',
      toAccount: to?.name ?? '—',
      amountMinor: move.fromAmountMinor ?? move.toAmountMinor,
      currency: to?.currency ?? from?.currency ?? 'UZS',
    };
    await answer(ctx, cancelled ? 'Перевод отменён' : 'Перевод вернул');
    await ctx.editMessageText(formatTransferMessage(view, cancelled), {
      parse_mode: 'HTML',
      reply_markup: transferKeyboard(move.id, cancelled),
    }).catch(() => undefined);
  } catch (error) {
    // Counts only: the accounts and the amount are the user's
    logger.error('Transfer press failed', error as Error, { cancelled });
    await answer(ctx, RU.errors.generic);
  }
}

/** Telegram refuses an answer to a press it no longer waits on; that is no error for the chat (#281). */
async function answer(ctx: BotContext, text?: string): Promise<void> {
  await ctx.answerCbQuery(text).catch(() => undefined);
}
