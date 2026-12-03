import {
  CAPTURE_RETRY_CALLBACK,
  createCaptureRetryHandler,
  createTextMessageHandler,
} from '../src/delivery/messaging/telegram/handlers/messageHandlers';
import { buildCaptureAck } from '../src/modules/quickCapture/application/buildCaptureAck';
import { CapturedTransaction, QuickCaptureResult } from '../src/modules/quickCapture/domain/quickCaptureTypes';
import { Transaction } from '../src/modules/transaction/domain/transactionEntity';
import { CaptureNotSavedError } from '../src/modules/voiceProcessing/domain/voiceErrors';

/**
 * #609: a phrase the database did not take gets «Отправить ещё раз». The button sends the same phrase with the client id
 * of the message it was written in: a write that did land after all is found by it instead of being written twice.
 */

const BOT_ID = 8_000_000_001;
const CHAT_ID = 131184740;
const PHRASE_MESSAGE_ID = 77;
// 2 September 2026, 21:00 in Tashkent: the phrase's day, not the day of the press
const SENT_AT = Math.floor(new Date('2026-09-02T16:00:00.000Z').getTime() / 1000);
const CLIENT_ID = `tg-${BOT_ID}-${CHAT_ID}-${PHRASE_MESSAGE_ID}`;
const NOT_SAVED = 'Не получилось записать — ничего не сохранил.\nНажмите «Отправить ещё раз».';

function captured(): CapturedTransaction {
  return {
    id: 'tx-1', amount: 18000, type: 'expense', semanticType: 'expense', category: 'transport', description: 'такси',
    date: '2026-09-02', confidence: 1, needsReview: false, countsAsRealExpense: true,
  };
}

function stored(): Transaction {
  return {
    id: 'tx-1', userId: String(CHAT_ID), amount: 18000, amountMinor: 1_800_000, currency: 'UZS', type: 'expense',
    semanticType: 'expense', category: 'Транспорт', description: 'такси', date: '2026-09-02', needsReview: false,
  };
}

function saved(): QuickCaptureResult {
  const transactions = [captured()];
  return {
    status: 'saved', text: 'такси 18к', source: 'telegram', transactions, debts: [],
    ack: buildCaptureAck(transactions, { debtsDetected: 0 }), review: { reasons: [] },
  };
}

/** The bot's record messages of the chat, as `bot_messages` keeps them: what a confirmation remembers is shown. */
function messageLog() {
  const shown: Array<{ messageId: number; recordIds: string[] }> = [];
  return {
    remember: jest.fn(async (input: { messageId: number; recordIds: string[] }) => {
      shown.unshift({ ...input });
      return { ...input };
    }),
    recent: jest.fn(async () => shown.map(message => ({ ...message }))),
    awaitingAmount: jest.fn().mockResolvedValue(null),
  };
}

function modules(capture: jest.Mock, log: ReturnType<typeof messageLog> = messageLog()) {
  return {
    quickCaptureModule: { getQuickCaptureService: () => ({ capture }) },
    transactionModule: {
      getGetTransactionByIdUseCase: () => ({
        execute: async (id: string) => (id === 'tx-1' ? { success: true, data: stored() } : { success: false, error: new Error('not found') }),
      }),
    },
    botMessageModule: { getLog: () => log },
  };
}

function buttons(options: any): Array<{ text: string; callback_data: string }> {
  return (options?.reply_markup?.inline_keyboard ?? []).flat();
}

/** The press of «Отправить ещё раз» under the bot's answer to the phrase message. */
function pressContext(
  capture: jest.Mock,
  phrase: Record<string, unknown> | null = {},
  presser = CHAT_ID,
  log: ReturnType<typeof messageLog> = messageLog(),
) {
  const answer = {
    message_id: 78,
    date: SENT_AT + 5,
    chat: { id: CHAT_ID, type: 'private' },
    text: NOT_SAVED,
    ...(phrase
      ? {
          reply_to_message: {
            message_id: PHRASE_MESSAGE_ID, date: SENT_AT, chat: { id: CHAT_ID, type: 'private' },
            from: { id: CHAT_ID, is_bot: false, first_name: 'Shukur' }, text: 'такси 18к', ...phrase,
          },
        }
      : {}),
  };
  return {
    botInfo: { id: BOT_ID },
    chat: { id: CHAT_ID },
    from: { id: presser, first_name: 'Shukur' },
    callbackQuery: { id: 'press-1', data: CAPTURE_RETRY_CALLBACK, message: answer },
    session: {},
    reply: jest.fn().mockResolvedValue({ message_id: 79, chat: { id: CHAT_ID } }),
    sendChatAction: jest.fn().mockResolvedValue(undefined),
    answerCbQuery: jest.fn().mockResolvedValue(true),
    editMessageReplyMarkup: jest.fn().mockResolvedValue(true),
    modules: modules(capture, log),
  };
}

/** The confirmations a press sent: the replies that are not «Не получилось записать». */
function confirmations(ctx: ReturnType<typeof pressContext>): unknown[] {
  return ctx.reply.mock.calls.filter(([text]) => String(text).includes('Расход'));
}

describe('«Отправить ещё раз» under a phrase that was not written (#609)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-09-03T05:00:00.000Z') });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('a phrase the database did not take is answered with the button, in reply to the phrase', async () => {
    const capture = jest.fn().mockRejectedValue(new CaptureNotSavedError());
    const reply = jest.fn().mockResolvedValue({ message_id: 78 });
    const ctx = {
      botInfo: { id: BOT_ID },
      message: { message_id: PHRASE_MESSAGE_ID, date: SENT_AT, text: 'такси 18к' },
      from: { id: CHAT_ID, first_name: 'Shukur' },
      chat: { id: CHAT_ID },
      session: {},
      reply,
      sendChatAction: jest.fn().mockResolvedValue(undefined),
      modules: modules(capture),
    };

    await createTextMessageHandler()(ctx as any);

    expect(reply).toHaveBeenCalledTimes(1);
    const [text, options] = reply.mock.calls[0];
    expect(text).toBe(NOT_SAVED);
    expect(buttons(options)).toEqual([{ text: 'Отправить ещё раз', callback_data: CAPTURE_RETRY_CALLBACK }]);
    expect(options.reply_parameters).toEqual(expect.objectContaining({ message_id: PHRASE_MESSAGE_ID }));
  });

  it('sends the same phrase again with the client id and the day of the message it was written in', async () => {
    const capture = jest.fn().mockResolvedValue(saved());
    const ctx = pressContext(capture);

    await createCaptureRetryHandler()(ctx as any);

    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith({
      text: 'такси 18к',
      userId: String(CHAT_ID),
      source: 'telegram',
      clientId: CLIENT_ID,
      inputDay: '2026-09-02',
    });
    // The button goes: the phrase is written now, a second press would only find the same records
    expect(ctx.editMessageReplyMarkup).toHaveBeenCalledWith(undefined);
    expect(ctx.answerCbQuery).toHaveBeenCalled();
    expect(String(ctx.reply.mock.calls.at(-1)[0])).toContain('Расход');
  });

  it('a press twice sends the same client id twice: the second finds what the first wrote instead of writing it again', async () => {
    const capture = jest.fn().mockResolvedValue(saved());

    await createCaptureRetryHandler()(pressContext(capture) as any);
    await createCaptureRetryHandler()(pressContext(capture) as any);

    expect(capture.mock.calls.map(([request]) => request.clientId)).toEqual([CLIENT_ID, CLIENT_ID]);
  });

  it('a second press after the first wrote the phrase does not send its confirmation twice (#618)', async () => {
    const log = messageLog();
    const capture = jest.fn()
      .mockResolvedValueOnce(saved())
      .mockResolvedValueOnce({ ...saved(), repeated: true });
    const retry = createCaptureRetryHandler();
    const first = pressContext(capture, {}, CHAT_ID, log);
    const second = pressContext(capture, {}, CHAT_ID, log);

    await retry(first as any);
    await retry(second as any);

    // the first press let its client id go: the second one sent the phrase again
    expect(capture).toHaveBeenCalledTimes(2);
    expect(confirmations(first)).toHaveLength(1);
    expect(confirmations(second)).toHaveLength(0);
    expect(second.answerCbQuery).toHaveBeenCalled();
  });

  it('a write that did land before the press is found and confirmed once, though the answer is a repeat (#618)', async () => {
    const capture = jest.fn().mockResolvedValue({ ...saved(), repeated: true });
    const ctx = pressContext(capture);

    await createCaptureRetryHandler()(ctx as any);

    expect(confirmations(ctx)).toHaveLength(1);
  });

  it('two presses at once send the phrase once and confirm it once (#618)', async () => {
    const waiting: Array<(result: QuickCaptureResult) => void> = [];
    const capture = jest.fn(() => new Promise<QuickCaptureResult>(resolve => { waiting.push(resolve); }));
    const finish = (result: QuickCaptureResult) => waiting.forEach(resolve => resolve(result));
    const log = messageLog();
    const retry = createCaptureRetryHandler();
    const first = pressContext(capture, {}, CHAT_ID, log);
    const second = pressContext(capture, {}, CHAT_ID, log);

    const pressed = [retry(first as any), retry(second as any)];
    await jest.advanceTimersByTimeAsync(0);
    finish(saved());
    await Promise.all(pressed);

    expect(capture).toHaveBeenCalledTimes(1);
    expect(confirmations(first).length + confirmations(second).length).toBe(1);
    expect(second.answerCbQuery).toHaveBeenCalled();
  });

  it.each([
    ['a photo with a caption', { photo: [{ file_id: 'p', file_unique_id: 'p', width: 1, height: 1 }], caption: 'такси 18к' }],
    ['a sticker', { sticker: { file_id: 's', file_unique_id: 's', width: 1, height: 1, is_animated: false, is_video: false, type: 'regular' } }],
  ])('under an answer to %s: nothing is sent, the press says it cannot be repeated (#618)', async (_kind, message) => {
    const capture = jest.fn();
    const ctx = pressContext(capture, message);
    const replied = ctx.callbackQuery.message as { reply_to_message: Record<string, unknown> };
    delete replied.reply_to_message.text;

    await createCaptureRetryHandler()(ctx as any);

    expect(capture).not.toHaveBeenCalled();
    expect(ctx.answerCbQuery).toHaveBeenCalledWith('Повторить не получится — отправьте сообщение заново.');
    expect(ctx.editMessageReplyMarkup).toHaveBeenCalledWith(undefined);
  });

  it('fails again: the answer gets the button again, still in reply to the phrase', async () => {
    const capture = jest.fn().mockRejectedValue(new CaptureNotSavedError());
    const ctx = pressContext(capture);

    await createCaptureRetryHandler()(ctx as any);

    const [text, options] = ctx.reply.mock.calls.at(-1);
    expect(text).toBe(NOT_SAVED);
    expect(buttons(options)).toEqual([{ text: 'Отправить ещё раз', callback_data: CAPTURE_RETRY_CALLBACK }]);
    expect(options.reply_parameters).toEqual(expect.objectContaining({ message_id: PHRASE_MESSAGE_ID }));
  });

  it('the phrase is gone — deleted, or the answer is older than Telegram shows a press — says it cannot be repeated', async () => {
    const capture = jest.fn();
    const ctx = pressContext(capture, null);

    await createCaptureRetryHandler()(ctx as any);

    expect(capture).not.toHaveBeenCalled();
    expect(ctx.answerCbQuery).toHaveBeenCalledWith('Повторить не получится — отправьте сообщение заново.');
    expect(ctx.editMessageReplyMarkup).toHaveBeenCalledWith(undefined);
  });

  it('a phrase written by someone else (a group) is not sent again for the one who pressed', async () => {
    const capture = jest.fn();
    const ctx = pressContext(capture, {}, 999);

    await createCaptureRetryHandler()(ctx as any);

    expect(capture).not.toHaveBeenCalled();
    expect(ctx.answerCbQuery).toHaveBeenCalledWith('Повторить не получится — отправьте сообщение заново.');
  });
});
