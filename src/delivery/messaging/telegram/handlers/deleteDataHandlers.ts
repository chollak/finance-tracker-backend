import { Telegraf } from 'telegraf';
import { BotContext } from '../types';
import { RU } from '../i18n/ru';
import { commandTrigger } from '../utils/command';
import { isChatClosed } from '../utils/chatClosed';
import { createLogger, LogCategory } from '../../../../shared/infrastructure/logging';

const logger = createLogger(LogCategory.TELEGRAM);

export const DELETE_DATA_CONFIRM = 'delete_my_data_confirm';
export const DELETE_DATA_KEEP = 'delete_my_data_keep';

/**
 * «Удалить мои данные» (#773): /delete_my_data asks first — it cannot be undone — and «Удалить всё» deletes everything
 * the app keeps of the person, as «Ещё» in the Mini App does. The question is changed into the answer, so the buttons
 * cannot be pressed twice.
 */
export function registerDeleteDataHandlers(bot: Telegraf<BotContext>): void {
  bot.command(commandTrigger('delete_my_data'), async (ctx) => {
    await ctx.reply(RU.deleteData.question, {
      reply_markup: {
        inline_keyboard: [[
          { text: RU.deleteData.confirm, callback_data: DELETE_DATA_CONFIRM },
          { text: RU.deleteData.keep, callback_data: DELETE_DATA_KEEP },
        ]],
      },
    }).catch((error) => logOrIgnore(error));
  });

  bot.action(DELETE_DATA_KEEP, async (ctx) => {
    await ctx.answerCbQuery().catch(() => undefined);
    await ctx.editMessageText(RU.deleteData.kept).catch((error) => logOrIgnore(error));
  });

  bot.action(DELETE_DATA_CONFIRM, async (ctx) => {
    await ctx.answerCbQuery().catch(() => undefined);
    const deleteMyData = ctx.modules.userModule.getDeleteMyDataUseCase();
    const telegramId = ctx.from?.id;
    if (!deleteMyData || !telegramId) {
      await ctx.reply(RU.deleteData.failed).catch((error) => logOrIgnore(error));
      return;
    }
    try {
      const user = await ctx.modules.userModule.getGetOrCreateUserUseCase().execute({ telegramId: String(telegramId) });
      const result = await deleteMyData.execute({ userId: user.id, telegramId: String(telegramId) });
      if (!result.success) throw result.error;
      await ctx.editMessageText(RU.deleteData.done).catch(() => ctx.reply(RU.deleteData.done));
    } catch (error) {
      logger.error('Delete my data failed', error as Error);
      await ctx.reply(RU.deleteData.failed).catch((replyError) => logOrIgnore(replyError));
    }
  });
}

function logOrIgnore(error: unknown): void {
  // The chat refuses the bot's messages (#309): nothing to answer there
  if (!isChatClosed(error)) logger.warn('Delete my data: a message was not sent', { error: (error as Error)?.message });
}
