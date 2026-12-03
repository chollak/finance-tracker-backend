import { Telegraf, Telegram } from 'telegraf';
import { InlineKeyboardButton } from 'telegraf/types';
import { BotContext } from '../types';
import { RU } from '../i18n/ru';
import { appLinkRows, formatDaySummary, formatMonthSummary } from '../formatters/summaryMessage';
import { appLinks } from '../utils/webAppUrl';
import { commandTrigger } from '../utils/command';
import { todayDateOnly } from '../../../../shared/domain/dates/dateOnly';
import { LOGIN_START_PREFIX } from '../../../../modules/auth/domain/webLogin';
import { handleLoginStart } from './loginHandlers';
import { createLogger, LogCategory } from '../../../../shared/infrastructure/logging';

const logger = createLogger(LogCategory.TELEGRAM);

/**
 * The command menu — «/» in the input field (board «Бот · меню команд»). Budgets left the bot with Д2; the
 * weekly review, /stats and /transactions with the design; /premium and /cancel_subscription keep working
 * outside the menu while monetisation waits (Д3).
 */
export const BOT_COMMANDS: ReadonlyArray<{ command: string; description: string }> = [
  { command: 'today', description: 'Итоги дня' },
  { command: 'month', description: 'Траты за месяц' },
  { command: 'undo', description: 'Отменить последнюю запись или вопрос' },
  { command: 'help', description: 'Как записывать' },
  { command: 'start', description: 'Что умеет бот' },
];

/** Sets the menu with setMyCommands; a refusal is logged — the bot works without its menu. */
export async function setCommandMenu(telegram: Pick<Telegram, 'setMyCommands'>): Promise<void> {
  try {
    await telegram.setMyCommands([...BOT_COMMANDS]);
  } catch (error) {
    logger.warn('Could not set the bot command menu', { error: (error as Error).message });
  }
}

/** /start, /help, /today and /month (FT-124); /undo is the record handlers'. */
export function registerCommandHandlers(bot: Telegraf<BotContext>) {
  bot.command(commandTrigger('start'), handleStart);
  bot.command(commandTrigger('help'), handleHelp);
  bot.command(commandTrigger('today'), handleToday);
  bot.command(commandTrigger('month'), handleMonth);
  // The month in numbers before FT-124: it answers as /month, outside the menu
  bot.command(commandTrigger('stats'), handleMonth);
}

function keyboard(rows: InlineKeyboardButton[][]) {
  return { reply_markup: { inline_keyboard: rows } };
}

/**
 * The user behind the update with the day it is: Tashkent's, as for every user (DEFAULT_TIME_ZONE). users.timezone is
 * written by nobody since #274 and read by nobody since #275.
 */
async function botUser(ctx: BotContext): Promise<{ id: string; today: string }> {
  const user = await ctx.modules.userModule.getGetOrCreateUserUseCase().execute({ telegramId: String(ctx.from?.id) });
  return { id: user.id, today: todayDateOnly() };
}

/** What follows /start: the parameter of a t.me/<bot>?start=… link. */
function startPayload(ctx: BotContext): string {
  const payload = (ctx as unknown as { payload?: unknown }).payload;
  if (typeof payload === 'string') return payload.trim();
  const text = (ctx.message as { text?: string } | undefined)?.text ?? '';
  return text.split(/\s+/).slice(1).join(' ').trim();
}

/**
 * The first message: what Kapelka is and how to write, «Открыть Kapelka ↗» (board «Бот · первое сообщение»). A link
 * from the browser's «Войти через Telegram» comes as /start login_<token> and asks to confirm the login (FT-128).
 */
async function handleStart(ctx: BotContext) {
  const payload = startPayload(ctx);
  if (payload.startsWith(LOGIN_START_PREFIX)) {
    await handleLoginStart(ctx, payload.slice(LOGIN_START_PREFIX.length));
    return;
  }
  try {
    await ctx.reply(RU.commands.start, { parse_mode: 'HTML', ...keyboard(appLinkRows('Открыть Kapelka', appLinks.home())) });
  } catch (error) {
    logger.error('/start command error', error as Error);
    await ctx.reply(RU.errors.generic);
  }
}

/** How to write and the commands. */
async function handleHelp(ctx: BotContext) {
  try {
    await ctx.reply(RU.commands.help, { parse_mode: 'HTML' });
  } catch (error) {
    logger.error('/help command error', error as Error);
    await ctx.reply(RU.errors.generic);
  }
}

/** Итоги дня on request: the evening summary of today so far (board «Бот · запись текстом и голосом», /today). */
async function handleToday(ctx: BotContext) {
  try {
    const summaries = ctx.modules.notificationModule?.getSummaries();
    if (!summaries) throw new Error('The notification module is not wired');
    const user = await botUser(ctx);
    const summary = await summaries.day(user.id, user.today);
    const notice = formatDaySummary(summary, { today: user.today, appUrl: appLinks.home() });
    await ctx.reply(notice.text, { parse_mode: 'HTML', ...keyboard(notice.keyboard) });
  } catch (error) {
    logger.error('/today command error', error as Error);
    await ctx.reply(RU.errors.generic);
  }
}

/** Траты за месяц: what Home's month tile shows, against the same days of the month before. */
async function handleMonth(ctx: BotContext) {
  try {
    const summaries = ctx.modules.notificationModule?.getSummaries();
    if (!summaries) throw new Error('The notification module is not wired');
    const user = await botUser(ctx);
    const summary = await summaries.month(user.id, user.today);
    const notice = formatMonthSummary(summary, { analyticsUrl: appLinks.analytics() });
    await ctx.reply(notice.text, { parse_mode: 'HTML', ...keyboard(notice.keyboard) });
  } catch (error) {
    logger.error('/month command error', error as Error);
    await ctx.reply(RU.errors.generic);
  }
}
