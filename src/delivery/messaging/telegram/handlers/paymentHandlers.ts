/**
 * Payment Handlers
 * Telegram bot handlers for Stars payment flow
 */

import { Telegraf } from 'telegraf';
import { message } from 'telegraf/filters';
import { SubscriptionModule } from '../../../../modules/subscription/subscriptionModule';
import { TelegramPaymentService } from '../../../../modules/subscription/infrastructure/TelegramPaymentService';
import { SUBSCRIPTION_PRICE_STARS } from '../../../../modules/subscription/domain/subscription';
import type { SubscriptionStatus } from '../../../../modules/subscription/application/getSubscription';
import { BotContext } from '../types';
import { commandTrigger } from '../utils/command';
import { createLogger, LogCategory } from '../../../../shared/infrastructure/logging';

const logger = createLogger(LogCategory.TELEGRAM);

/**
 * Helper to get user UUID from telegram ID
 */
async function getUserId(ctx: BotContext): Promise<string> {
  const telegramId = String(ctx.from!.id);
  const user = await ctx.modules.userModule.getGetOrCreateUserUseCase().execute({
    telegramId,
    userName: ctx.from?.username,
    firstName: ctx.from?.first_name,
    lastName: ctx.from?.last_name,
    languageCode: ctx.from?.language_code,
  });
  return user.id;
}

/** /premium and an old buy button while limits are off (Д3): nothing to buy (#319). */
export const EVERYTHING_FREE = 'Сейчас всё бесплатно — лимитов нет.';

/** Errors reach the admin alert (#702), so the person is told it will be sorted out, not sent to a support that is not there. */
const ACTIVATION_FAILED = 'Платёж получен, но Premium не включился. Мы видим ошибку и включим его вручную.';

const BUY_BUTTON = { text: `Купить Premium · ${SUBSCRIPTION_PRICE_STARS} Stars`, callback_data: 'buy_premium' };

/** The Premium a person has: its kind and the days left; no emoji, no Markdown («Пастель»). */
function premiumStatusText(status: SubscriptionStatus): string {
  const lines = ['У вас Premium.'];
  const source = status.subscription?.source;
  if (source === 'lifetime') lines.push('Навсегда.');
  if (source === 'gift') lines.push('Подарок.');
  if (source === 'trial') lines.push('Пробный период.');
  const daysLeft = source === 'trial' ? status.trialDaysLeft : status.subscriptionDaysLeft;
  if (source !== 'lifetime' && daysLeft !== null) lines.push(`Осталось дней: ${daysLeft}.`);
  return lines.join('\n');
}

export function registerPaymentHandlers(
  bot: Telegraf<BotContext>,
  subscriptionModule: SubscriptionModule,
  paymentService: TelegramPaymentService
): void {
  // Command to show subscription info and buy button. While limits are off (Д3) everything is free, so nothing is sold (#319)
  bot.command(commandTrigger('premium'), async (ctx) => {
    try {
      const userId = await getUserId(ctx);
      const status = await subscriptionModule
        .getGetSubscriptionUseCase()
        .execute(userId);

      if (status.isPremium) {
        await ctx.reply(premiumStatusText(status));
        return;
      }

      if (!subscriptionModule.freeLimitsEnabled) {
        await ctx.reply(EVERYTHING_FREE);
        return;
      }

      const { transactions, voiceInputs } = status.limits;
      const usage = (used: number, limit: number | null) => (limit === null ? `${used}` : `${used} из ${limit}`);
      await ctx.reply(
        'Ваш текущий план: Free\n' +
          `За этот месяц записей ${usage(transactions.used, transactions.limit)}, ` +
          `голосовых ${usage(voiceInputs.used, voiceInputs.limit)}.\n\n` +
          `Premium — ${SUBSCRIPTION_PRICE_STARS} Stars в месяц: записи и голосовые без лимита.`,
        { reply_markup: { inline_keyboard: [[BUY_BUTTON]] } }
      );
    } catch (error) {
      logger.error('/premium command error', error as Error);
      await ctx.reply('Произошла ошибка. Попробуйте позже.');
    }
  });

  // Callback for buy button
  bot.action('buy_premium', async (ctx) => {
    // Telegram refuses the answer to a press it no longer waits on — the press came behind a slow update («query is
    // too old»). The spinner is gone by then; the refusal must not stop the invoice (#386), as with the record buttons
    await ctx.answerCbQuery().catch(() => undefined);

    // An old «Купить Premium» under a message sent while limits were on: no invoice for what is free now (#319)
    if (!subscriptionModule.freeLimitsEnabled) {
      await ctx.reply(EVERYTHING_FREE);
      return;
    }

    const chatId = ctx.chat!.id;

    try {
      // Get user UUID for payment payload
      const userId = await getUserId(ctx);

      await paymentService.sendPremiumInvoice({
        chatId,
        userId,
      });
    } catch (error) {
      logger.error('Error sending invoice', error as Error);
      await ctx.reply('Не удалось создать счёт. Попробуйте позже.');
    }
  });

  // CRITICAL: Must respond to pre_checkout_query within 10 seconds!
  bot.on('pre_checkout_query', async (ctx) => {
    try {
      const payload = paymentService.parsePayload(ctx.preCheckoutQuery.invoice_payload);

      if (!payload) {
        await ctx.answerPreCheckoutQuery(false, 'Неверные данные платежа');
        return;
      }

      // Validate payload
      if (payload.type !== 'premium') {
        await ctx.answerPreCheckoutQuery(false, 'Неизвестный тип подписки');
        return;
      }

      // All checks passed, approve the payment
      await ctx.answerPreCheckoutQuery(true);
    } catch (error) {
      logger.error('pre_checkout_query error', error as Error);
      // CRITICAL: Always respond, even on error
      await ctx.answerPreCheckoutQuery(false, 'Ошибка обработки платежа');
    }
  });

  // Handle successful payment
  bot.on(message('successful_payment'), async (ctx) => {
    try {
      const payment = ctx.message.successful_payment;

      const payload = paymentService.parsePayload(payment.invoice_payload);

      if (!payload) {
        logger.error('Failed to parse successful_payment payload');
        await ctx.reply(ACTIVATION_FAILED);
        return;
      }

      // Get user UUID
      const userId = await getUserId(ctx);

      // CRITICAL: Save charge IDs for potential refunds
      const telegramPaymentChargeId = payment.telegram_payment_charge_id;
      const providerPaymentChargeId = payment.provider_payment_charge_id;

      // Create subscription
      const subscription = await subscriptionModule
        .getCreateSubscriptionUseCase()
        .execute({
          userId,
          tier: 'premium',
          source: 'payment',
          priceStars: payment.total_amount,
          telegramPaymentChargeId,
          providerPaymentChargeId,
        });

      logger.info('Subscription created', { userId, subscriptionId: subscription.id });

      await ctx.reply('Спасибо за покупку Premium. Записи и голосовые — без лимита.');
    } catch (error) {
      logger.error('Error processing successful payment', error as Error);
      await ctx.reply(ACTIVATION_FAILED);
    }
  });

  // Command to cancel subscription
  bot.command(commandTrigger('cancel_subscription'), async (ctx) => {
    try {
      // Get user UUID
      const userId = await getUserId(ctx);

      const result = await subscriptionModule
        .getCancelSubscriptionUseCase()
        .execute({ userId });

      await ctx.reply(result.message);
    } catch (error) {
      logger.error('Error cancelling subscription', error as Error);
      await ctx.reply('Произошла ошибка при отмене подписки.');
    }
  });
}
