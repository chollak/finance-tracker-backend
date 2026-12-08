import { randomBytes } from 'crypto';
import { Markup, Telegraf } from 'telegraf';
import { InlineKeyboardMarkup } from 'telegraf/types';
import { BotContext } from '../types';
import { RU } from '../i18n/ru';
import { botUserId } from '../utils/userCategories';
import { AssistantAction } from '../../../../modules/transaction/domain/assistantCommand';
import { CaptureAssistantReply } from '../../../../modules/quickCapture/domain/quickCaptureTypes';
import { createLogger, LogCategory } from '../../../../shared/infrastructure/logging';

const logger = createLogger(LogCategory.TELEGRAM);

/** The callback data of an assistant's button (#896): `ast:<token>`. */
export const ASSISTANT_CALLBACK = 'ast';
const UNDO_LABEL = 'Отменить';
/** A button older than this, or pushed out by newer ones, answers that it is stale. */
const BUTTON_TTL_MS = 24 * 60 * 60 * 1000;
const BUTTON_LIMIT = 1000;

/**
 * The actions behind the assistant's buttons (#896). Telegram keeps 64 bytes of a button's data — an action does not
 * fit — so the button carries a token and the action stays here, with whose it is. In memory only: after a restart a
 * press answers that the button is stale, and the person asks again.
 */
export class AssistantButtons {
  private actions = new Map<string, { userId: string; action: AssistantAction; at: number }>();

  constructor(private now: () => number = () => Date.now()) {}

  keep(userId: string, action: AssistantAction): string {
    const token = randomBytes(9).toString('base64url');
    this.actions.set(token, { userId, action, at: this.now() });
    while (this.actions.size > BUTTON_LIMIT) this.actions.delete(this.actions.keys().next().value as string);
    return token;
  }

  /** The action of a token for this user; null when it is unknown, stale or someone else's. */
  take(token: string, userId: string): AssistantAction | null {
    const kept = this.actions.get(token);
    if (!kept || kept.userId !== userId || this.now() - kept.at > BUTTON_TTL_MS) return null;
    return kept.action;
  }
}

const buttons = new AssistantButtons();

function button(label: string, userId: string, action: AssistantAction) {
  return Markup.button.callback(label.slice(0, 64), `${ASSISTANT_CALLBACK}:${buttons.keep(userId, action)}`);
}

/** The buttons of a reply: the choices one per row, the confirmation, or «Отменить» after a change. */
export function assistantKeyboard(userId: string, reply: Omit<CaptureAssistantReply, 'answer'>): InlineKeyboardMarkup | undefined {
  if (reply.choices?.length) return Markup.inlineKeyboard(reply.choices.map(choice => [button(choice.label, userId, choice.action)])).reply_markup;
  if (reply.confirm) return Markup.inlineKeyboard([[button(reply.confirm.label, userId, reply.confirm.action)]]).reply_markup;
  if (reply.done) return Markup.inlineKeyboard([[button(UNDO_LABEL, userId, reply.done.undo)]]).reply_markup;
  return undefined;
}

/** The assistant's reply to a phrase that was a command over past records (#896). */
export async function sendAssistantReply(ctx: BotContext, userId: string, reply: CaptureAssistantReply): Promise<void> {
  const keyboard = assistantKeyboard(userId, reply);
  await ctx.reply(reply.answer, keyboard ? { reply_markup: keyboard } : {});
}

/** A press of an assistant's button: the action is made — confirmed, chosen or undone — and the message says what was done. */
export function registerAssistantHandlers(bot: Telegraf<BotContext>): void {
  bot.action(new RegExp(`^${ASSISTANT_CALLBACK}:([\\w-]+)$`), async ctx => {
    const token = (ctx as unknown as { match?: RegExpMatchArray }).match?.[1] ?? '';
    try {
      const userId = await botUserId(ctx);
      const action = buttons.take(token, userId);
      const ask = ctx.modules.transactionModule.getAskKapelkaUseCase();
      if (!action || !ask) {
        await ctx.answerCbQuery(RU.errors.staleButton).catch(() => undefined);
        return;
      }
      const result = await ask.apply({ userId, action });
      if (!result.success) {
        await ctx.answerCbQuery(RU.errors.staleButton).catch(() => undefined);
        return;
      }
      await ctx.answerCbQuery().catch(() => undefined);
      const keyboard = assistantKeyboard(userId, result.data);
      await ctx.editMessageText(result.data.answer, keyboard ? { reply_markup: keyboard } : {}).catch(() => undefined);
      logger.info('Assistant button pressed', { kind: action.kind });
    } catch (error) {
      logger.error('Assistant button failed', error as Error);
      await ctx.answerCbQuery(RU.errors.generic).catch(() => undefined);
    }
  });
}
