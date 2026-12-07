import { Telegraf, Telegram } from 'telegraf';
import { registerTransferHandlers, sendTransferMessages } from '../src/delivery/messaging/telegram/handlers/transferHandlers';
import { formatTransferMessage } from '../src/delivery/messaging/telegram/formatters/transferMessage';
import { BotContext } from '../src/delivery/messaging/telegram/types';

jest.mock('../src/delivery/messaging/telegram/utils/userCategories', () => ({ botUserId: async () => 'user-1' }));

/** #763: a transfer a phrase made gets its own message with «Отменить»; the press deletes the move, «Вернуть» brings it back. */
const transfer = { id: 'move-1', fromAccount: 'Карта', toAccount: 'Наличные', amountMinor: 20000000, currency: 'UZS' as const, date: '2026-12-07' };

function botWith(setDeleted: jest.Mock) {
  const bot = new Telegraf<BotContext>('123:test');
  const calls: Array<{ method: string; payload: any }> = [];
  jest.spyOn(Telegram.prototype, 'callApi').mockImplementation(async (method: string, payload: any) => {
    calls.push({ method, payload });
    return true as any;
  });
  (bot as any).botInfo = { id: 1, is_bot: true, first_name: 'Kapelka', username: 'kapelka_bot' };
  bot.use((ctx, next) => {
    (ctx as any).modules = {
      accountModule: {
        getSetMoveDeletedUseCase: () => ({ execute: setDeleted }),
        getBook: () => ({
          listForUser: async () => [
            { id: 'card', name: 'Карта', currency: 'UZS' },
            { id: 'cash', name: 'Наличные', currency: 'UZS' },
          ],
        }),
      },
    };
    return next();
  });
  registerTransferHandlers(bot);
  return { bot, calls };
}

const press = (data: string) => ({
  update_id: 1,
  callback_query: {
    id: 'press-1',
    from: { id: 131184740, is_bot: false, first_name: 'Shukur' },
    chat_instance: '1',
    data,
    message: { message_id: 5, date: 0, chat: { id: 131184740, type: 'private' }, text: 'Перевёл' },
  },
}) as any;

const move = (deleted: boolean) => ({
  success: true,
  data: { id: 'move-1', kind: 'transfer', fromAccountId: 'card', toAccountId: 'cash', fromAmountMinor: 20000000, toAmountMinor: 20000000, deletedAt: deleted ? new Date() : null },
});

afterEach(() => jest.restoreAllMocks());

describe('a transfer made from a phrase in the bot (#763)', () => {
  it('reads «Перевёл: Карта → Наличные · 200 000 сум» and escapes the names', () => {
    expect(formatTransferMessage(transfer)).toContain('Карта → Наличные · 200 000 сум');
    expect(formatTransferMessage({ ...transfer, fromAccount: '<b>' })).toContain('&lt;b&gt;');
    expect(formatTransferMessage(transfer, true)).toMatch(/^Перевод отменён/);
  });

  it('is sent with «Отменить»', async () => {
    const reply = jest.fn().mockResolvedValue(undefined);
    await sendTransferMessages({ reply } as unknown as BotContext, [transfer]);

    expect(reply).toHaveBeenCalledWith(expect.stringContaining('Перевёл'), expect.objectContaining({
      reply_markup: { inline_keyboard: [[{ text: 'Отменить', callback_data: 'move_undo:move-1' }]] },
    }));
  });

  it('«Отменить» deletes the move and offers «Вернуть»', async () => {
    const setDeleted = jest.fn().mockResolvedValue(move(true));
    const { bot, calls } = botWith(setDeleted);

    await bot.handleUpdate(press('move_undo:move-1'));

    expect(setDeleted).toHaveBeenCalledWith({ userId: 'user-1', moveId: 'move-1', deleted: true });
    const edit = calls.find(call => call.method === 'editMessageText')!;
    expect(edit.payload.text).toMatch(/^Перевод отменён: Карта → Наличные · 200 000 сум/);
    expect(edit.payload.reply_markup).toEqual({ inline_keyboard: [[{ text: 'Вернуть', callback_data: 'move_redo:move-1' }]] });
    expect(calls.filter(call => call.method === 'answerCallbackQuery')).toHaveLength(1);
  });

  it('«Вернуть» brings it back', async () => {
    const setDeleted = jest.fn().mockResolvedValue(move(false));
    const { bot, calls } = botWith(setDeleted);

    await bot.handleUpdate(press('move_redo:move-1'));

    expect(setDeleted).toHaveBeenCalledWith({ userId: 'user-1', moveId: 'move-1', deleted: false });
    expect(calls.find(call => call.method === 'editMessageText')!.payload.reply_markup.inline_keyboard[0][0].text).toBe('Отменить');
  });

  it('a move that is not the user\'s: the button no longer works', async () => {
    const setDeleted = jest.fn().mockResolvedValue({ success: false, error: new Error('not found') });
    const { bot, calls } = botWith(setDeleted);

    await bot.handleUpdate(press('move_undo:other'));

    expect(calls.find(call => call.method === 'answerCallbackQuery')!.payload.text).toBe('Эта кнопка больше не работает.');
    expect(calls.some(call => call.method === 'editMessageText')).toBe(false);
  });
});
