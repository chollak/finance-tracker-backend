/**
 * Subscription Middleware for Telegram Bot
 * Checks limits before processing voice/text input
 */

import { Context, Middleware } from 'telegraf';
import { SubscriptionModule } from '../../../../modules/subscription/subscriptionModule';
import { UserModule } from '../../../../modules/user/userModule';
import { LimitType } from '../../../../modules/subscription/domain/usageLimit';
import { SUBSCRIPTION_PRICE_STARS } from '../../../../modules/subscription/domain/subscription';
import { createLogger, LogCategory } from '../../../../shared/infrastructure/logging';
import { lookUpBotUser } from '../utils/userCategories';

const logger = createLogger(LogCategory.SUBSCRIPTION);

/**
 * The update's user, as the bot looked them up once for the update (#443); null when the lookup failed — the limit
 * check then lets the action go on (a policy question for the subscription decision, #443 point 8).
 */
async function getUserUUID(ctx: Context, userModule: UserModule): Promise<string | null> {
  if (!ctx.from) return null;
  return lookUpBotUser(ctx, userModule).catch(() => null);
}

/**
 * Whether the user may go on with an action that counts against the limit; when not, the paywall is sent.
 * Fails open: an error while checking lets the action go on. Used by the middleware below and by an answer
 * that adds a record outside it — «Сколько?» of an item named without an amount (FT-123).
 */
export async function checkTelegramLimit(
  ctx: Context,
  subscriptionModule: SubscriptionModule,
  userId: string,
  limitType: LimitType
): Promise<boolean> {
  try {
    const result = await subscriptionModule
      .getCheckLimitUseCase()
      .execute({ userId, limitType });

    if (!result.allowed) {
      // Paywall: plain text, no emoji (#319, «Пастель»)
      await ctx.reply(`${result.message}\n\nPremium — ${SUBSCRIPTION_PRICE_STARS} Stars в месяц, подробнее — /premium.`, {
        reply_markup: {
          inline_keyboard: [[{ text: `Купить Premium · ${SUBSCRIPTION_PRICE_STARS} Stars`, callback_data: 'buy_premium' }]],
        },
      });
      return false; // Don't proceed with action
    }

    return true;
  } catch (error) {
    logger.error('Error in telegram subscription middleware', error as Error);
    // Allow action on error (fail open)
    return true;
  }
}

/**
 * Create middleware to check limit before action.
 * Fails open too: without a sender, or when the user cannot be resolved, the action goes on unchecked.
 */
export function createTelegramCheckLimitMiddleware(
  subscriptionModule: SubscriptionModule,
  userModule: UserModule,
  limitType: LimitType
): Middleware<Context> {
  return async (ctx, next) => {
    if (!ctx.from) {
      return next();
    }

    const userId = await getUserUUID(ctx, userModule);
    if (!userId) {
      return next(); // Fail open if can't get user
    }

    if (await checkTelegramLimit(ctx, subscriptionModule, userId, limitType)) return next();
  };
}
