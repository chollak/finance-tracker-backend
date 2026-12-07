import { Telegraf } from 'telegraf';
import { message } from 'telegraf/filters';
import { Update } from 'telegraf/types';
import { BotContext, MessageContext } from '../types';
import { RU, formatAmount } from '../i18n/ru';
import { downloadVoiceFile, cleanupFile } from '../utils';
import { quickAddCategory } from '../utils/userCategories';
import { assumedThousands, botMessageLog, chatIdOf, guessedIds, sendKeptConfirmation, sendRecordMessage } from '../utils/recordMessageView';
import { messageClientId, telegramClientId, withMessageClientId } from '../utils/messageClientId';
import { messageDay, sentDay } from '../utils/messageTime';
import { RecentMediaGroups } from '../utils/recentMediaGroups';
import { answerAmountQuestion } from './recordHandlers';
import { parseAmountReply, refusalText } from '../utils/amountReply';
import { fromMinor } from '../../../../shared/domain/money/money';
import { ExternalServiceError, StorageError } from '../../../../shared/domain/errors/AppError';
import { AiDailyLimitError } from '../../../../shared/domain/ai/aiDailyLimit';
import { DetectedDebt } from '../../../../modules/voiceProcessing/domain/processedTransaction';
import { notWrittenText } from '../utils/notWrittenText';
import { sendTransferMessages } from './transferHandlers';
import { isChatClosed } from '../utils/chatClosed';
import { COMMAND } from '../utils/command';
import { SubscriptionModule } from '../../../../modules/subscription/subscriptionModule';
import { UserModule } from '../../../../modules/user/userModule';
import {
  createTelegramCheckLimitMiddleware,
} from '../middleware/subscriptionMiddleware';
import { resolveUserIdToUUID } from '../../../../shared/application/helpers/userIdResolver';
import { LimitType } from '../../../../modules/subscription/domain/usageLimit';
import { createLogger, LogCategory } from '../../../../shared/infrastructure/logging';
import { toCapturedTransaction } from '../../../../modules/quickCapture/application/toCapturedTransaction';
import { AudioConversionError, HeardTextTooLongError, NoSpeechDetectedError } from '../../../../modules/voiceProcessing/domain/voiceErrors';
import { MAX_CAPTURE_TEXT_LENGTH } from '../../../../modules/voiceProcessing/domain/captureTextLimit';
import { Transaction } from '../../../../modules/transaction/domain/transactionEntity';
import { BotMessage } from '../../../../modules/botMessage/domain/botMessage';
import { HandledMessage } from '../../../../modules/botMessage/domain/handledMessage';
import { todayDateOnly } from '../../../../shared/domain/dates/dateOnly';

const logger = createLogger(LogCategory.TELEGRAM_MSG);

async function sendProcessingFeedback(ctx: BotContext): Promise<void> {
  try {
    await ctx.sendChatAction('typing');
  } catch {
    // Best-effort UX feedback only; processing must continue even if Telegram rejects chat action.
  }
}

/**
 * Helper to increment usage counter (fire and forget)
 */
async function incrementUsage(
  subscriptionModule: SubscriptionModule | undefined,
  userId: string,
  limitType: LimitType
): Promise<void> {
  if (!subscriptionModule) return;

  try {
    await subscriptionModule.getIncrementUsageUseCase().execute({ userId, limitType });
  } catch (error) {
    logger.error(`Failed to increment ${limitType} usage`, error as Error);
  }
}

/**
 * The user behind the update. A lookup that fails throws `UserLookupError` (#315): what the message says is written
 * for that user or not at all — under the Telegram id it was a record no screen reads.
 */
async function resolveUserId(ctx: BotContext, userModule: UserModule | undefined): Promise<string> {
  const telegramId = String(ctx.from?.id ?? 'unknown');
  return userModule ? resolveUserIdToUUID(telegramId, userModule) : telegramId;
}

/** The press of «Отправить ещё раз» under a phrase the database did not take (#609). */
export const CAPTURE_RETRY_CALLBACK = 'capture_retry';

/**
 * «Не получилось записать» with «Отправить ещё раз», in reply to the phrase (#609): the reply is how the press finds
 * the phrase again — its text and its message id, so its client id — with nothing kept by the bot, after a restart too.
 */
function notSavedWithRetry(phraseMessageId: number) {
  return {
    reply_parameters: { message_id: phraseMessageId, allow_sending_without_reply: true },
    reply_markup: { inline_keyboard: [[{ text: RU.capture.retry, callback_data: CAPTURE_RETRY_CALLBACK }]] },
  };
}

async function replyWithError(ctx: BotContext, error: unknown, phraseMessageId?: number): Promise<void> {
  // The chat refuses the bot's messages (#309): an answer would be one more 403
  if (isChatClosed(error)) return;
  // The AI readings of the day are spent (#770)
  if (error instanceof AiDailyLimitError) {
    await ctx.reply(RU.capture.aiDailyLimit(error.limit));
    return;
  }
  // A failed AI call says so in the user's words; its own message («External service error: OpenAI Chat») is for the log
  if (error instanceof ExternalServiceError) {
    await ctx.reply(RU.errors.aiUnavailable, { parse_mode: 'HTML' });
    return;
  }
  // The database did not take the record (#299): said in the user's words, and that the message can be sent again
  if (error instanceof StorageError) {
    if (phraseMessageId === undefined) await ctx.reply(RU.capture.notSaved);
    else await ctx.reply(RU.capture.notSavedRetry, notSavedWithRetry(phraseMessageId));
    return;
  }
  // Any other error: its message is English and written for the log and the API (#302), the chat gets the bot's words
  await ctx.reply(RU.errors.generic);
}

/**
 * Text in a chat where a message waits for an amount (FT-122, FT-123): after «Сумму», «не 25, а 28», a large
 * amount, «Сколько?». It runs ahead of the free limit: an amount there corrects a record already written, so
 * the paywall must not answer it. The answer to «Сколько?» adds a record, so it checks the limit itself
 * (answerMissing). Any other text closes the question and goes on to the capture; a text too long to parse never
 * reaches it — refuseTooLongText answers it first and the question stays open (#559, #562).
 */
export function createAmountAnswerMiddleware(userModule?: UserModule) {
  return async function answerAmount(ctx: BotContext, next: () => Promise<void>): Promise<void> {
    const text = ctx.message && 'text' in ctx.message ? ctx.message.text : '';
    // Commands, an empty text and the amount of a quick-add category are not answers to «Сумму»
    if (!text.trim() || COMMAND.test(text) || ctx.session?.pendingAction?.type === 'awaiting_amount') return next();

    let answered: boolean;
    try {
      // The user first (#315): not found for a failure, the text is neither an answer nor a phrase — the question stays
      answered = await answerAmountQuestion(ctx, text, await resolveUserId(ctx, userModule));
    } catch (error) {
      logger.error('Amount answer error', error instanceof Error ? error : new Error(String(error)), { telegramId: ctx.from?.id });
      await replyWithError(ctx, error);
      return;
    }
    if (!answered) return next();
  };
}

/** The chat's recent bot record messages, newest first; none without the log. */
async function recentBotMessages(ctx: BotContext): Promise<BotMessage[]> {
  const log = botMessageLog(ctx);
  const chatId = chatIdOf(ctx);
  return log && chatId ? log.recent(chatId) : [];
}

/** What the bot did with the chat message, as `handled_messages` keeps it; null without the log. */
async function handledMessage(ctx: BotContext, clientId: string): Promise<HandledMessage | null> {
  const log = botMessageLog(ctx);
  return log ? log.handled(clientId) : null;
}

/**
 * A message Telegram sends again (FT-167): the bot stopped before confirming it to Telegram — a restart while it was
 * being handled — and what it did carries the message's client id: the records it wrote, or the row of
 * `handled_messages` — a bot message whose question it answered, the confirmation it was about to send (FT-172).
 * Nothing is written, changed or parsed again (a voice is not even downloaded). The confirmation is sent only if no bot
 * message shows the records yet, for the process may have stopped before sending it — as it was kept, with «Сколько?»,
 * «Расслышал», «?» and «понял как». First in the text and voice chains, ahead of the questions and the free limit.
 */
export function createRepeatedMessageGuard(userModule?: UserModule) {
  return async function skipRepeatedMessage(ctx: BotContext, next: () => Promise<void>): Promise<void> {
    const clientId = messageClientId(ctx);
    if (!clientId) return next();

    let userId: string;
    let earlier: Transaction[];
    let handled: HandledMessage | null;
    let recent: BotMessage[];
    try {
      // A user lookup that fails goes on as the other lookups here do (#315): the handler looks the user up itself
      // and answers, and the message's client id keeps a repeat from being written twice
      userId = await resolveUserId(ctx, userModule);
      [earlier, handled, recent] = await Promise.all([
        ctx.modules.transactionModule.findByClientId(userId, clientId),
        handledMessage(ctx, clientId),
        recentBotMessages(ctx),
      ]);
    } catch (error) {
      logger.error('Failed to look for what a repeated message did', error as Error, { telegramId: ctx.from?.id });
      return next();
    }

    const kept = handled?.confirmation ?? null;
    if (kept || earlier.length > 0) {
      const recordIds = kept ? kept.recordIds : earlier.map(record => record.id!);
      logger.info('Telegram sent a handled message again; its records are not written twice', { userId, records: recordIds.length });
      const shown = recent.some(message => message.recordIds.some(id => recordIds.includes(id)));
      try {
        if (!shown) await (kept ? sendKeptConfirmation(ctx, userId, kept) : sendRecordMessage(ctx, { userId, recordIds }));
      } catch (error) {
        logger.error('Failed to confirm the records of a repeated message', error as Error, { userId });
      }
      return;
    }

    if (handled) {
      logger.info('Telegram sent a handled message again; it changes nothing more', { userId });
      return;
    }
    return next();
  };
}

/**
 * A command no handler took — removed with the design (/budget, /week, /transactions) or never there — gets
 * the board's answer instead of silence (FT-124). Every command handler is registered before the text handlers.
 */
export async function answerUnknownCommand(ctx: BotContext, next: () => Promise<void>): Promise<void> {
  const text = ctx.message && 'text' in ctx.message ? ctx.message.text : '';
  if (!COMMAND.test(text)) return next();
  await ctx.reply(RU.commands.unknown);
}

/** The refusal of a text longer than the capture path parses (#310): nothing written, nothing sent to the AI. */
async function replyTooLong(ctx: BotContext, textLength: number): Promise<void> {
  logger.info('Text is longer than the capture path parses; nothing written', { telegramId: ctx.from?.id, textLength });
  await ctx.reply(RU.capture.tooLong);
}

/**
 * A text longer than the capture path parses is refused ahead of «Сумму» and of the free limit (#562): the paywall
 * would promise what the text cannot get — bought, it is still refused. The amount question stays open, as for a voice
 * heard that long (#559). A command, an empty text and the amount of a quick-add category go on: they have their own
 * answers.
 */
export async function refuseTooLongText(ctx: BotContext, next: () => Promise<void>): Promise<void> {
  const text = ctx.message && 'text' in ctx.message ? ctx.message.text : '';
  if (text.length <= MAX_CAPTURE_TEXT_LENGTH || COMMAND.test(text) || ctx.session?.pendingAction?.type === 'awaiting_amount') {
    return next();
  }
  await replyTooLong(ctx, text.length);
}

/**
 * What a person may send that the bot does not read (#279). A GIF comes with `document` too. A location, a contact, a
 * poll and a dice stay unanswered: they are not a try to write a record.
 */
const UNSUPPORTED_MESSAGE_KEYS = ['photo', 'audio', 'video_note', 'video', 'document', 'sticker'] as const;

/**
 * A message with a photo, an audio file, a video note, a video, a document or a sticker. One guard written by hand,
 * not six `message(...)` filters, and the handler below typed with the context the guard gives: so `bot.on()` adds
 * next to nothing to `tsc` (#328).
 */
export function isUnsupportedMessage(update: Update): update is Update.MessageUpdate {
  return 'message' in update && UNSUPPORTED_MESSAGE_KEYS.some(key => key in update.message);
}

/** A file a bank statement or receipt comes as — xlsx, xls, csv, pdf (QA 2026-12-07): it gets where to load it. */
const STATEMENT_FILE = /\.(xlsx|xls|csv|pdf)$/i;

function isStatementFile(message: MessageContext['message']): boolean {
  const document = 'document' in message ? message.document : undefined;
  return Boolean(document?.file_name && STATEMENT_FILE.test(document.file_name.trim()));
}

/**
 * One line instead of silence (#279): the bot reads only a text and a voice; a caption is not read either. An album
 * comes as a message per photo or video, with one `media_group_id`: only its first message is answered.
 */
export function createUnsupportedMessageAnswer(albums: RecentMediaGroups = new RecentMediaGroups()) {
  return async function answerUnsupportedMessage(ctx: MessageContext): Promise<void> {
    const album = 'media_group_id' in ctx.message ? ctx.message.media_group_id : undefined;
    if (album && !albums.isFirst(`${ctx.chat.id}:${album}`)) return;
    await ctx.reply(isStatementFile(ctx.message) ? RU.capture.statementFile : RU.capture.unsupported);
  };
}

/**
 * The filters of the text and the voice chains as types, given to `bot.on<…>()` (#328). Left to inference, they took
 * nearly all of `tsc`'s check time: `on()` inferred the filter from every handler typed with `BotContext`, member by
 * member of the narrowed context. Given, it infers nothing; each handler is still checked against the context of its
 * filter. Types only: the JavaScript of this file is the same byte for byte.
 */
type TextMessageFilter = ReturnType<typeof message<['text']>>;
type VoiceMessageFilter = ReturnType<typeof message<['voice']>>;

/**
 * Register message handlers with subscription limit checks
 */
export function registerMessageHandlers(
  bot: Telegraf<BotContext>,
  subscriptionModule?: SubscriptionModule,
  userModule?: UserModule
) {
  // Voice inputs are counted inside the voice handler; created transactions are counted by
  // CreateTransactionUseCase.
  const skipRepeated = createRepeatedMessageGuard(userModule);
  const answerAmount = createAmountAnswerMiddleware(userModule);
  const textHandler = createTextMessageHandler(userModule, subscriptionModule);
  const voiceHandler = createVoiceMessageHandler(userModule, subscriptionModule);

  // «Отправить ещё раз» under a phrase the database did not take (#609)
  bot.action(CAPTURE_RETRY_CALLBACK, createCaptureRetryHandler(userModule));

  // If subscription module is provided, apply limit checking middleware
  if (subscriptionModule && userModule) {
    const checkTransactionLimit = createTelegramCheckLimitMiddleware(
      subscriptionModule,
      userModule,
      'transactions'
    );
    const checkVoiceLimit = createTelegramCheckLimitMiddleware(
      subscriptionModule,
      userModule,
      'voice_inputs'
    );

    // Text message handler with limit check; a message sent again, an unknown command, a text too long to parse and
    // the answer to «Сумму» go first
    bot.on<TextMessageFilter>(
      message('text'),
      skipRepeated,
      answerUnknownCommand,
      refuseTooLongText,
      answerAmount,
      checkTransactionLimit,
      textHandler
    );

    // Voice message handler with limit check
    bot.on<VoiceMessageFilter>(
      message('voice'),
      skipRepeated,
      checkVoiceLimit,
      voiceHandler
    );
  } else {
    // Fallback without subscription checks
    bot.on<TextMessageFilter>(message('text'), skipRepeated, answerUnknownCommand, refuseTooLongText, answerAmount, textHandler);
    bot.on<VoiceMessageFilter>(message('voice'), skipRepeated, voiceHandler);
  }

  // A photo, an audio file, a video note, a video, a document or a sticker: after the text and the voice, in both
  // branches; an album — once
  bot.on(isUnsupportedMessage, createUnsupportedMessageAnswer());
}

/**
 * Create text message handler with userModule for userId resolution
 */
// Text capture no longer counts usage itself (CreateTransactionUseCase does); the second parameter is
// kept so the handler factories share one signature.
export function createTextMessageHandler(userModule?: UserModule, _subscriptionModule?: SubscriptionModule) {
  return async function handleTextMessage(ctx: BotContext) {
    const text = ctx.message && 'text' in ctx.message ? ctx.message.text : '';

    // A command was answered before: by its handler or by answerUnknownCommand. A text that only starts with «/»
    // («/ 25к кофе») is a phrase like any other (#309); it was dropped in silence
    if (COMMAND.test(text)) return;

    const userName = `${ctx.from?.first_name || ''} ${ctx.from?.last_name || ''}`.trim() || 'User';
    // Before anything is read or written (#315): a lookup that fails is answered as a write that failed (#299)
    let userId: string;
    try {
      userId = await resolveUserId(ctx, userModule);
    } catch (error) {
      logger.error('Text message error: the user was not looked up', error as Error, { telegramId: ctx.from?.id });
      await replyWithError(ctx, error);
      return;
    }

    try {
      // Handle Quick Add - awaiting amount after category selection
      if (ctx.session?.pendingAction?.type === 'awaiting_amount') {
        await sendProcessingFeedback(ctx);
        await handleQuickAddAmount(ctx, text, userId, userName);
        return;
      }

      if (!text || text.trim().length === 0) {
        await ctx.reply(RU.errors.emptyMessage);
        return;
      }

      // Longer than the API parses (#310): Telegram sends up to 4096 characters. Refused whole, before the AI — so
      // nothing is written and the confirmation, never sent, cannot leave the records for the person to send again.
      // In the bot refuseTooLongText answers it first (#562); this is for the handler used on its own
      if (text.length > MAX_CAPTURE_TEXT_LENGTH) {
        await replyTooLong(ctx, text.length);
        return;
      }

      await sendProcessingFeedback(ctx);
    } catch (error) {
      logger.error('Text message error', error instanceof Error ? error : new Error(String(error)), { userId, textLength: text.length });
      await replyWithError(ctx, error);
      return;
    }

    // The message's client id: sent again after a restart, it does not write its records twice (FT-167). Its day:
    // read the morning after, an evening's phrase is still the evening's (FT-182)
    const clientId = messageClientId(ctx);
    const inputDay = messageDay(ctx);
    await capturePhrase(ctx, {
      text,
      userId,
      ...(clientId ? { clientId } : {}),
      ...(inputDay ? { inputDay } : {}),
      ...(ctx.message ? { messageId: ctx.message.message_id } : {}),
    });
  };
}

/** A phrase to write: its text, whose it is, and the message it came in — its client id, day and id (#609). */
interface PhraseCapture {
  text: string;
  userId: string;
  clientId?: string;
  inputDay?: string;
  messageId?: number;
  /**
   * «Отправить ещё раз» (#618): records found by the client id that a bot message of the chat already shows are not
   * confirmed again — a press after the one that wrote them. Found and shown nowhere — the failed write did land —
   * they are confirmed. Only the last 20 bot messages (`RECENT_MESSAGES_LIMIT`) are looked at: a confirmation older
   * than that comes again, which is harmless.
   */
  confirmOnce?: boolean;
}

/** A bot message of the chat already shows one of the records; false when the log cannot say. */
async function alreadyShown(ctx: BotContext, recordIds: string[]): Promise<boolean> {
  try {
    const recent = await recentBotMessages(ctx);
    return recent.some(message => message.recordIds.some(id => recordIds.includes(id)));
  } catch (error) {
    logger.warn('Could not read the chat\'s record messages; the records are confirmed', { error: (error as Error).message });
    return false;
  }
}

/**
 * Writes the phrase and answers it: the confirmation, what was refused, the debts. A write the database did not take is
 * answered with «Отправить ещё раз» (#609). Shared by a text message and that button.
 */
async function capturePhrase(ctx: BotContext, phrase: PhraseCapture): Promise<void> {
  const { text, userId } = phrase;
  try {
    // Telegram is a client of the shared capture boundary; parsing, the conservative
    // semantic safeguards and persistence all stay inside it.
    const result = await ctx.modules.quickCaptureModule.getQuickCaptureService().capture({
      text,
      userId,
      source: 'telegram',
      ...(phrase.clientId ? { clientId: phrase.clientId } : {}),
      ...(phrase.inputDay ? { inputDay: phrase.inputDay } : {}),
    });

    const recordIds = result.transactions.map(tx => tx.id);
    if (phrase.confirmOnce && result.repeated && recordIds.length > 0 && await alreadyShown(ctx, recordIds)) {
      logger.info('A phrase sent again is already confirmed; not confirmed twice', { userId, records: recordIds.length });
      return;
    }

    // A transfer between own accounts the phrase named (#763): its own message, with «Отменить»
    await sendTransferMessages(ctx, result.transfers);
    const withoutAmount = result.withoutAmount ?? [];
    const notWritten = result.notWritten ?? [];
    if (result.transfers?.length && result.transactions.length === 0 && result.debts.length === 0 && withoutAmount.length === 0) {
      if (notWritten.length > 0) await ctx.reply(notWrittenText(notWritten));
      return;
    }
    if (result.transactions.length === 0 && result.debts.length === 0 && withoutAmount.length === 0) {
      // Nothing to write: say how to write it, with an example (FT-123) — or what was refused and why (#299)
      if (notWritten.length > 0) await ctx.reply(notWrittenText(notWritten));
      else await ctx.reply(RU.capture.notUnderstood, { parse_mode: 'HTML' });
      return;
    }

    // One confirmation for all records of the phrase (FT-122); what had no amount is asked (FT-123)
    await sendRecordMessage(ctx, {
      userId,
      recordIds,
      guessed: guessedIds(result.transactions),
      assumed: assumedThousands(result.transactions),
      missing: withoutAmount,
    });
    // What the phrase named but the bot refused to write, after what it did write (#299)
    if (notWritten.length > 0) await ctx.reply(notWrittenText(notWritten));

    for (const debt of result.debts) {
      await sendDebtResponse(ctx, debt, false);
    }

    // Transactions are counted against the free limit by CreateTransactionUseCase, once per
    // created transaction; counting here as well doubled the usage.
  } catch (error) {
    // How long the phrase was, not its words (#269). The day's AI readings spent is expected: a warning, errors reach
    // the admins in Telegram (#702, #770)
    if (error instanceof AiDailyLimitError) logger.warn('Text message over the daily AI limit', { userId });
    else logger.error('Text message error', error instanceof Error ? error : new Error(String(error)), {
      userId,
      textLength: text.length,
    });

    await replyWithError(ctx, error, phrase.messageId);
  }
}

interface PhraseToRetry {
  text: string;
  clientId: string;
  inputDay: string;
  messageId: number;
}

/**
 * The phrase «Отправить ещё раз» was sent under: `gone` when the answer no longer replies to a text — deleted, or the
 * answer is older than Telegram shows with a press — and `others` when someone else wrote it (a group).
 */
function phraseToRetry(ctx: BotContext): PhraseToRetry | 'gone' | 'others' {
  const answer = ctx.callbackQuery?.message;
  const phrase = answer && 'reply_to_message' in answer ? answer.reply_to_message : undefined;
  const botId = ctx.botInfo?.id;
  const chatId = ctx.chat?.id;
  if (!phrase || !('text' in phrase) || typeof botId !== 'number' || typeof chatId !== 'number') return 'gone';
  if (phrase.from?.id === undefined || phrase.from.id !== ctx.from?.id) return 'others';
  return {
    text: phrase.text,
    clientId: telegramClientId(botId, chatId, phrase.message_id),
    inputDay: sentDay(new Date(phrase.date * 1000)),
    messageId: phrase.message_id,
  };
}

/**
 * «Отправить ещё раз» (#609): the phrase again, with the client id of the message it was written in — not a new one.
 * A write that did land after all is then found by it (FT-106) and confirmed, not written twice; one that did not is
 * written now. Dated by the day the phrase was sent (FT-182). The phrase is read from the message the answer replies
 * to, so the button works after a restart; when it is gone the press says so. The button goes once pressed. The free
 * limit is not asked again: it let this phrase in, and nothing was written.
 *
 * A phrase edited after the answer goes with its new text and the old client id (#618): when the first write did land,
 * its records — of the old text — are found and confirmed, and the new text is not written; when it did not, the new
 * text is.
 */
export function createCaptureRetryHandler(userModule?: UserModule) {
  // The phrases being sent again (#618): a double tap comes as two presses at once, the second is only answered
  const running = new Set<string>();

  return async function retryCapture(ctx: BotContext): Promise<void> {
    const phrase = phraseToRetry(ctx);
    if (phrase === 'gone' || phrase === 'others') {
      await ctx.answerCbQuery(RU.capture.retryGone).catch(() => undefined);
      // Someone else's phrase keeps its button for its author
      if (phrase === 'gone') await dropRetryButton(ctx);
      return;
    }
    await ctx.answerCbQuery().catch(() => undefined);
    if (running.has(phrase.clientId)) return;
    running.add(phrase.clientId);
    try {
      await dropRetryButton(ctx);
      await retryPhrase(ctx, phrase, userModule);
    } finally {
      running.delete(phrase.clientId);
    }
  };
}

async function retryPhrase(ctx: BotContext, phrase: PhraseToRetry, userModule: UserModule | undefined): Promise<void> {
  let userId: string;
  try {
    userId = await resolveUserId(ctx, userModule);
  } catch (error) {
    logger.error('Capture retry error: the user was not looked up', error as Error, { telegramId: ctx.from?.id });
    await replyWithError(ctx, error, phrase.messageId);
    return;
  }
  await sendProcessingFeedback(ctx);
  await capturePhrase(ctx, { ...phrase, userId, confirmOnce: true });
}

/** Takes «Отправить ещё раз» off its message; a message Telegram no longer edits keeps it — a press there is safe. */
async function dropRetryButton(ctx: BotContext): Promise<void> {
  await ctx.editMessageReplyMarkup(undefined).catch(() => undefined);
}

/**
 * Create voice message handler with userModule for userId resolution
 */
export function createVoiceMessageHandler(userModule?: UserModule, subscriptionModule?: SubscriptionModule) {
  return async function handleVoiceMessage(ctx: BotContext) {
    let filePath: string | undefined;
    // Before the voice is downloaded and heard (#315): a lookup that fails is answered as a write that failed (#299)
    let userId: string;
    try {
      userId = await resolveUserId(ctx, userModule);
    } catch (error) {
      logger.error('Voice message error: the user was not looked up', error as Error, { telegramId: ctx.from?.id });
      await ctx.reply(error instanceof StorageError ? RU.capture.notSavedVoice : RU.errors.voiceProcessing);
      return;
    }

    const voice = ctx.message && 'voice' in ctx.message ? ctx.message.voice : null;
    if (!voice) {
      await ctx.reply(RU.errors.voiceProcessing);
      return;
    }

    try {
      await sendProcessingFeedback(ctx);

      // Get file link from Telegram
      const fileLink = await ctx.telegram.getFileLink(voice.file_id);

      if (!fileLink?.href) {
        await ctx.reply(RU.errors.voiceProcessing);
        return;
      }

      // Download voice file
      filePath = await downloadVoiceFile(fileLink.href, voice.file_id);

      const { voiceModule } = ctx.modules;

      // Process voice input. «Сумму» under a record waits for an amount: a voice that is only an amount
      // answers it, any other closes it before its records are written (FT-122, «Один вопрос за раз»).
      // Dated by the day it was sent, as a text (FT-182)
      let answered = false;
      const today = messageDay(ctx);
      const result = await voiceModule.getProcessVoiceInputUseCase().execute(
        { filePath, userId, source: 'telegram', ...withMessageClientId(ctx), ...(today ? { today } : {}) },
        { takeHeardText: async heard => (answered = await answerAmountQuestion(ctx, heard, userId)) }
      );

      if (answered) {
        incrementUsage(subscriptionModule, userId, 'voice_inputs').catch(() => {});
        return;
      }

      // A transfer between own accounts it named (#763): its own message, with «Отменить»
      await sendTransferMessages(ctx, result.transfers);
      const withoutAmount = result.withoutAmount ?? [];
      const notWritten = result.notWritten ?? [];
      const nothingElse = result.transactions.length === 0 && (!result.debts || result.debts.length === 0) && withoutAmount.length === 0;
      if (nothingElse && result.transfers?.length) {
        if (notWritten.length > 0) await ctx.reply(notWrittenText(notWritten));
        incrementUsage(subscriptionModule, userId, 'voice_inputs').catch(() => {});
        return;
      }
      if (nothingElse) {
        // Heard, but nothing to write («привет»): the answer to a text of the same words, with an example
        // (FT-123, board «Бот · не понял, не расслышал»). «Не расслышал» is for a voice with no words in it.
        // Heard and read, but refused for what it says: what and why (#299)
        if (notWritten.length > 0) await ctx.reply(notWrittenText(notWritten));
        else await ctx.reply(RU.capture.notUnderstood, { parse_mode: 'HTML' });
        return;
      }

      // The same confirmation as for text, with what the bot heard quoted (FT-122)
      const captured = result.transactions.map(toCapturedTransaction);
      await sendRecordMessage(ctx, {
        userId,
        recordIds: result.transactions.map(tx => tx.id),
        guessed: guessedIds(captured),
        assumed: assumedThousands(captured),
        missing: withoutAmount,
        heard: result.text,
      });
      if (notWritten.length > 0) await ctx.reply(notWrittenText(notWritten));

      // Process each debt
      if (result.debts && result.debts.length > 0) {
        for (const debt of result.debts) {
          await sendDebtResponse(ctx, debt, true);
        }
      }

      // Increment voice_inputs usage after successful processing (fire and forget).
      // Created transactions are counted by CreateTransactionUseCase.
      incrementUsage(subscriptionModule, userId, 'voice_inputs').catch(() => {});
    } catch (error) {
      // A voice heard too long is an expected refusal, logged once as a warning by the use case (#559). A voice with no
      // words in it is one too: a warning, not an error, since errors reach the admins in Telegram (#702)
      if (error instanceof NoSpeechDetectedError) {
        logger.warn('Voice message without speech', { userId });
      } else if (error instanceof AiDailyLimitError) {
        logger.warn('Voice message over the daily AI limit', { userId });
      } else if (!(error instanceof HeardTextTooLongError)) {
        logger.error('Voice message error', error instanceof Error ? error : new Error(String(error)), {
          userId,
          fileId: voice.file_id,
        });
      }

      if (isChatClosed(error)) {
        // The chat refuses the bot's messages (#309): an answer would be one more 403
      } else if (error instanceof NoSpeechDetectedError) {
        await ctx.reply(RU.capture.notHeard);
      } else if (error instanceof HeardTextTooLongError) {
        // Heard longer than the capture path parses (#310): nothing of it written
        await ctx.reply(RU.capture.tooLongVoice);
      } else if (error instanceof AiDailyLimitError) {
        // The AI readings of the day are spent (#770): heard, but not read
        await ctx.reply(RU.capture.aiDailyLimit(error.limit));
      } else if (error instanceof AudioConversionError) {
        // The voice could not be made into a file the recognition reads (#446): no service failed
        await ctx.reply(RU.capture.notConvertedVoice);
      } else if (error instanceof ExternalServiceError) {
        await ctx.reply(RU.errors.aiUnavailable, { parse_mode: 'HTML' });
      } else if (error instanceof StorageError) {
        // Heard and read, but the database did not take the records (#299): nothing is written, say it again
        await ctx.reply(RU.capture.notSavedVoice);
      } else {
        // Any other error, «Voice file not found: <path>» among them (#302): its text is for the log
        await ctx.reply(RU.errors.voiceProcessing);
      }
    } finally {
      // Clean up downloaded file
      if (filePath) {
        await cleanupFile(filePath);
      }
    }
  };
}

/**
 * The amount after a quick-add category button of a message sent before FT-124. Read as the answer to «Сколько?»
 * reads it (FT-207): «150,000» and «150к» are 150 000, a bare «500» is 500 000 сум and the confirmation says so,
 * сумы are whole, «$» and «нал» count. It was `parseFloat` with the first comma for a point: «150,000» was 150.
 */
async function handleQuickAddAmount(
  ctx: BotContext,
  text: string,
  userId: string,
  userName: string
) {
  const category = ctx.session.pendingAction?.type === 'awaiting_amount'
    ? ctx.session.pendingAction.category
    : null;

  if (!category) {
    ctx.session.pendingAction = undefined;
    return;
  }

  const reply = parseAmountReply(text, { currency: 'UZS' });
  if (!reply) {
    await ctx.reply(RU.errors.amountExpected, {
      parse_mode: 'HTML',
    });
    return;
  }
  if (reply.kind !== 'amount') {
    await ctx.reply(refusalText(reply));
    return;
  }

  // Clear pending action
  ctx.session.pendingAction = undefined;

  const { transactionModule } = ctx.modules;

  try {
    // The button's category: a category id, or an old static id from a message sent before FT-099
    const picked = await quickAddCategory(ctx, userId, category);
    const categoryDisplay = picked.name;

    // Create transaction directly without AI parsing
    const transactionData = {
      userId,
      userName,
      amount: fromMinor(reply.amountMinor),
      amountMinor: reply.amountMinor,
      currency: reply.currency,
      source: 'telegram' as const,
      category: picked.category,
      categoryId: picked.categoryId,
      type: 'expense' as const,
      description: categoryDisplay,
      // The day the amount was sent (FT-182)
      date: messageDay(ctx) ?? todayDateOnly(),
      // Sent again after a restart, when the session that asked for it is gone, the amount writes nothing (FT-167)
      ...withMessageClientId(ctx),
    };

    // As the answer to «Сколько?» is written: «нал» chooses the account, «60$» without a dollar account awaits review
    const createResult = await transactionModule.getCreateTransactionUseCase().execute(transactionData, {
      ...(reply.account ? { accountHint: { kind: reply.account } } : {}),
      allowCurrencyMismatch: true,
    });

    if (!createResult.success) {
      throw createResult.error;
    }

    // The same confirmation as a record written by text (FT-122), with «"500" понял как 500 000 сум»
    const recordId = createResult.data;
    const assumed = reply.written ? { [recordId]: { written: reply.written, amountMinor: reply.amountMinor } } : undefined;
    await sendRecordMessage(ctx, { userId, recordIds: [recordId], assumed });

  } catch (error) {
    logger.error('Quick add error', error as Error);
    // The error's message is for the log (#302)
    await ctx.reply(RU.errors.generic);
  }
}

/**
 * Send debt response message
 */
async function sendDebtResponse(
  ctx: BotContext,
  debt: DetectedDebt,
  isVoice: boolean
) {
  const isOwedToMe = debt.debtType === 'owed_to_me';
  const icon = isVoice ? '🎤 ' : '';

  let message = `${icon}${RU.debt.created}\n\n`;
  message += `<b>${isOwedToMe ? RU.debt.owedToMe : RU.debt.iOwe}</b>\n`;
  message += `👤 ${isOwedToMe ? RU.debt.personFrom : RU.debt.person}: <b>${debt.personName}</b>\n`;
  message += `💰 ${RU.debt.amount}: <b>${formatAmount(debt.amount)}</b>\n`;

  if (debt.dueDate) {
    const dueDateFormatted = new Date(debt.dueDate).toLocaleDateString('ru-RU', {
      day: 'numeric',
      month: 'long',
    });
    message += `📅 ${RU.debt.dueDate}: <b>${dueDateFormatted}</b>\n`;
  }

  if (debt.linkedTransactionId) {
    message += `\n<i>${RU.debt.withTransaction}</i>`;
  }

  await ctx.reply(message, { parse_mode: 'HTML' });
}
