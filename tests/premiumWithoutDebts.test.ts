import { Telegram } from 'telegraf';
import { TelegramPaymentService } from '../src/modules/subscription/infrastructure/TelegramPaymentService';
import { EVERYTHING_FREE, registerPaymentHandlers } from '../src/delivery/messaging/telegram/handlers/paymentHandlers';
import { SubscriptionModule } from '../src/modules/subscription/subscriptionModule';

/**
 * #265 (decision 2026-11-04): debts are gone, so the Premium the bot sells does not promise them — not in `/premium`, not
 * in the Telegram Stars invoice its button sends, not in the thanks after the payment. The rest of `/premium` is #319.
 */

const DEBT_WORDING = /долг/i;

type Handler = (ctx: any) => Promise<void>;

/** A bot that only keeps the handlers registerPaymentHandlers gives it. */
function botWithHandlers() {
  const handlers: Record<string, Handler> = {};
  const triggers: Record<string, string | RegExp> = {};
  const bot = {
    // A command's trigger is its name in any case (#421): `/^premium$/i` is kept as `/premium`
    command: (trigger: string | RegExp, handler: Handler) => {
      const name = `/${typeof trigger === 'string' ? trigger : trigger.source.replace(/^\^|\$$/g, '')}`;
      handlers[name] = handler;
      triggers[name] = trigger;
    },
    action: (name: string, handler: Handler) => { handlers[name] = handler; },
    on: (filter: unknown, handler: Handler) => {
      handlers[typeof filter === 'string' ? filter : 'successful_payment'] = handler;
    },
  };
  return { bot, handlers, triggers };
}

function contextFor(extra: Record<string, unknown> = {}) {
  return {
    from: { id: 131265001, username: 'shukur', first_name: 'Шукур' },
    chat: { id: 131265001 },
    modules: {
      userModule: { getGetOrCreateUserUseCase: () => ({ execute: async () => ({ id: 'user-uuid-265' }) }) },
    },
    reply: jest.fn().mockResolvedValue(undefined),
    answerCbQuery: jest.fn().mockResolvedValue(undefined),
    ...extra,
  };
}

const freePlan = {
  isPremium: false,
  subscription: null,
  limits: {
    transactions: { used: 3, limit: null, remaining: null },
    voiceInputs: { used: 1, limit: null, remaining: null },
  },
};

const subscriptionModule = {
  freeLimitsEnabled: true,
  getGetSubscriptionUseCase: () => ({ execute: async () => freePlan }),
  getCreateSubscriptionUseCase: () => ({ execute: async () => ({ id: 'sub-265' }) }),
} as unknown as SubscriptionModule;

describe('Premium promises no debts (#265)', () => {
  it('the Telegram Stars invoice lists no debts', async () => {
    const sendInvoice = jest.fn().mockResolvedValue(undefined);
    const service = new TelegramPaymentService({ sendInvoice } as unknown as Telegram);

    await service.sendPremiumInvoice({ chatId: 1, userId: 'user-uuid-265' });

    const invoice = sendInvoice.mock.calls[0][1];
    expect(invoice.description).toContain('без лимита');
    expect(invoice.description).not.toMatch(DEBT_WORDING);
    expect(invoice.title).not.toMatch(DEBT_WORDING);
  });

  // #421, #612: Telegraf matches the trigger against the command's name; «/PREMIUM» is /premium
  it.each(['premium', 'PREMIUM', 'Premium'])('the trigger of /premium takes «%s»', (name) => {
    const { bot, triggers } = botWithHandlers();
    registerPaymentHandlers(bot as never, subscriptionModule, {} as TelegramPaymentService);

    const trigger = triggers['/premium'];
    expect(trigger).toBeInstanceOf(RegExp);
    expect((trigger as RegExp).test(name)).toBe(true);
  });

  it('/premium on the free plan names no debts', async () => {
    const { bot, handlers } = botWithHandlers();
    registerPaymentHandlers(bot as never, subscriptionModule, {} as TelegramPaymentService);
    const ctx = contextFor();

    await handlers['/premium'](ctx);

    const [text] = ctx.reply.mock.calls[0];
    expect(text).toContain('Ваш текущий план: Free');
    expect(text).not.toMatch(DEBT_WORDING);
  });

  it('the thanks after the payment names no debts', async () => {
    const { bot, handlers } = botWithHandlers();
    const paymentService = { parsePayload: () => ({ userId: 'user-uuid-265', type: 'premium' }) } as unknown as TelegramPaymentService;
    registerPaymentHandlers(bot as never, subscriptionModule, paymentService);
    const ctx = contextFor({
      message: {
        successful_payment: {
          invoice_payload: '{}', total_amount: 100, telegram_payment_charge_id: 'tg-1', provider_payment_charge_id: 'pr-1',
        },
      },
    });

    await handlers.successful_payment(ctx);

    const [text] = ctx.reply.mock.calls[0];
    expect(text).toContain('Спасибо за покупку Premium');
    expect(text).not.toMatch(DEBT_WORDING);
  });
});

/** #319: while limits are off (Д3) everything is free — /premium sells nothing; no emoji, no promises of what is not there. */
describe('/premium while limits are off (#319)', () => {
  const EMOJI = /\p{Extended_Pictographic}/u;
  const limitsOff = { ...subscriptionModule, freeLimitsEnabled: false } as unknown as SubscriptionModule;

  it('/premium answers one line, with no buy button', async () => {
    const { bot, handlers } = botWithHandlers();
    registerPaymentHandlers(bot as never, limitsOff, {} as TelegramPaymentService);
    const ctx = contextFor();

    await handlers['/premium'](ctx);

    expect(ctx.reply).toHaveBeenCalledWith(EVERYTHING_FREE);
  });

  it('an old «Купить Premium» sends no invoice', async () => {
    const { bot, handlers } = botWithHandlers();
    const sendPremiumInvoice = jest.fn();
    registerPaymentHandlers(bot as never, limitsOff, { sendPremiumInvoice } as unknown as TelegramPaymentService);
    const ctx = contextFor();

    await handlers.buy_premium(ctx);

    expect(sendPremiumInvoice).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(EVERYTHING_FREE);
  });

  it('a Premium owner sees the days left, plain text', async () => {
    const premium = {
      ...subscriptionModule,
      getGetSubscriptionUseCase: () => ({
        execute: async () => ({ ...freePlan, isPremium: true, subscription: { source: 'gift' }, subscriptionDaysLeft: 12 }),
      }),
    } as unknown as SubscriptionModule;
    const { bot, handlers } = botWithHandlers();
    registerPaymentHandlers(bot as never, premium, {} as TelegramPaymentService);
    const ctx = contextFor();

    await handlers['/premium'](ctx);

    const [text, extra] = ctx.reply.mock.calls[0];
    expect(text).toBe('У вас Premium.\nПодарок.\nОсталось дней: 12.');
    expect(extra).toBeUndefined();
  });

  it('no text about Premium has emoji, Markdown or «аналитика»', async () => {
    const { bot, handlers } = botWithHandlers();
    const sendInvoice = jest.fn().mockResolvedValue(undefined);
    const service = new TelegramPaymentService({ sendInvoice } as unknown as Telegram);
    registerPaymentHandlers(bot as never, subscriptionModule, service);
    const offer = contextFor();
    await handlers['/premium'](offer);
    await service.sendPremiumInvoice({ chatId: 1, userId: 'u' });
    const invoice = sendInvoice.mock.calls[0][1];

    const texts = [offer.reply.mock.calls[0][0], offer.reply.mock.calls[0][1].reply_markup.inline_keyboard[0][0].text,
      invoice.title, invoice.description];
    for (const text of texts) {
      expect(text).not.toMatch(EMOJI);
      expect(text).not.toMatch(/аналитик/i);
    }
    expect(offer.reply.mock.calls[0][1].parse_mode).toBeUndefined();
  });
});
