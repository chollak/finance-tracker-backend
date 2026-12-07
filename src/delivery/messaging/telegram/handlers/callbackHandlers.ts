import { Telegraf } from 'telegraf';
import { BotContext } from '../types';
import { RU } from '../i18n/ru';

/**
 * The last word on a press no handler took — a button of a message from an older version of the bot: answered, or
 * the spinner turns for 15 seconds and nothing happens. Registered after every other handler.
 */
export function registerUnknownPressHandler(bot: Telegraf<BotContext>) {
  bot.on('callback_query', ctx => answerPress(ctx, RU.errors.staleButton));
}

/**
 * The answer to a press. Telegram refuses it for a press it no longer waits on — the bot was down or behind a long
 * update («query is too old»); the spinner goes by itself then, and the refusal must not reach `bot.catch`, which
 * would tell the chat «Произошла ошибка» (#281).
 */
async function answerPress(ctx: BotContext, text?: string): Promise<void> {
  await ctx.answerCbQuery(text).catch(() => undefined);
}
