import { Telegraf, Telegram } from 'telegraf';
import { registerUnknownPressHandler } from '../src/delivery/messaging/telegram/handlers/callbackHandlers';
import { BotContext } from '../src/delivery/messaging/telegram/types';

/**
 * A press of a button no handler knows — of a message from an older version of the bot — is answered, so its spinner
 * stops at once instead of turning for 15 seconds (QA 2026-12-07). A press a handler knows is not answered twice.
 */
function botWithCalls() {
  const bot = new Telegraf<BotContext>('123:test');
  const calls: Array<{ method: string; payload: any }> = [];
  // handleUpdate answers through a Telegram of its own: the prototype's call is the one to catch
  jest.spyOn(Telegram.prototype, 'callApi').mockImplementation(async (method: string, payload: any) => {
    calls.push({ method, payload });
    return true as any;
  });
  (bot as any).botInfo = { id: 1, is_bot: true, first_name: 'Kapelka', username: 'kapelka_bot' };
  return { bot, calls };
}

function press(data: string) {
  return {
    update_id: 1,
    callback_query: {
      id: 'press-1',
      from: { id: 131184740, is_bot: false, first_name: 'Shukur' },
      chat_instance: '1',
      data,
      message: { message_id: 5, date: 0, chat: { id: 131184740, type: 'private' } },
    },
  } as any;
}

afterEach(() => jest.restoreAllMocks());

describe('a press no handler knows', () => {
  it('is answered with a short note, so the spinner stops', async () => {
    const { bot, calls } = botWithCalls();
    registerUnknownPressHandler(bot);

    await bot.handleUpdate(press('gone:feature:42'));

    const answers = calls.filter(call => call.method === 'answerCallbackQuery');
    expect(answers).toHaveLength(1);
    expect(answers[0].payload).toMatchObject({ callback_query_id: 'press-1', text: 'Эта кнопка больше не работает.' });
  });

  // #311: the quick-add and «Изменить / Удалить / Подтвердить» buttons of messages sent before FT-122 and FT-124
  it.each(['quickadd:c-cafe', 'edit:t1', 'delete:t1', 'confirm:t1', 'back'])('answers %s of an old message as stale', async (data) => {
    const { bot, calls } = botWithCalls();
    registerUnknownPressHandler(bot);

    await bot.handleUpdate(press(data));

    const answers = calls.filter(call => call.method === 'answerCallbackQuery');
    expect(answers).toHaveLength(1);
    expect(answers[0].payload).toMatchObject({ text: 'Эта кнопка больше не работает.' });
  });

  it('does not take a press an earlier handler took', async () => {
    const { bot, calls } = botWithCalls();
    bot.action('known', ctx => ctx.answerCbQuery('ok'));
    registerUnknownPressHandler(bot);

    await bot.handleUpdate(press('known'));

    const answers = calls.filter(call => call.method === 'answerCallbackQuery');
    expect(answers).toHaveLength(1);
    expect(answers[0].payload).toMatchObject({ text: 'ok' });
  });
});
