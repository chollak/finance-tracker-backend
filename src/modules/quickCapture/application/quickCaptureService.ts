import { ProcessTextInputUseCase } from '../../voiceProcessing/application/processTextInput';
import { RecordPaymentUseCase } from '../../voiceProcessing/application/recordPayment';
import { CreateTransactionUseCase } from '../../transaction/application/createTransaction';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { ErrorFactory, NotFoundError, ValidationError } from '../../../shared/domain/errors/AppError';
import { buildCaptureAck } from './buildCaptureAck';
import { capturedFromRecord, toCapturedTransaction } from './toCapturedTransaction';
import { CAPTURED_AT_LIMITS, captureDayOf, capturedAtProblem } from '../domain/capturedAt';
import { todayDateOnly } from '../../../shared/domain/dates/dateOnly';
import { APPLE_PAY_SOURCE, RecordSource } from '../../transaction/domain/recordSource';
import { Transaction } from '../../transaction/domain/transactionEntity';
import {
  AmountAnswerRequest,
  CaptureLeftovers,
  CaptureAssistantReply,
  CaptureCommands,
  CaptureLeftoversStore,
  CapturedNotWritten,
  CapturedTransfer,
  CaptureReplay,
  CaptureReviewReason,
  CapturedTransaction,
  PaymentCaptureRequest,
  QuickCaptureRequest,
  ReadyRecordCaptureRequest,
  QuickCaptureResult,
  QuickCaptureStatus,
} from '../domain/quickCaptureTypes';

const logger = getLogger(LogCategory.TRANSACTION);

const CAPTURED_AT_TOO_OLD = `capturedAt is older than ${CAPTURED_AT_LIMITS.ageMs / 86_400_000} days`;

/**
 * The shared quick-capture boundary. It owns the client-facing contract (status + ack)
 * and nothing else: parsing, the conservative transfer/savings/withdrawal safeguards and
 * persistence all stay inside ProcessTextInputUseCase, which this service only wraps.
 *
 * A record that could not be written is not a status (#299): the pipeline throws `CaptureNotSavedError` with nothing
 * of the phrase left written, and it goes on to the caller — a `500` on the HTTP route — so the capture is sent again.
 */
export class QuickCaptureService {
  /** Captures with a clientId still being parsed, so a retry waits for them instead of parsing again. */
  private inFlight = new Map<string, Promise<QuickCaptureResult>>();

  constructor(
    private processTextInputUseCase: ProcessTextInputUseCase,
    private replay?: CaptureReplay,
    /** The server's clock, for the limits of `capturedAt`. */
    private now: () => Date = () => new Date(),
    /** Writes a payment the iOS app sends ready (FT-176). */
    private recordPayment?: RecordPaymentUseCase,
    /** Writes a ready record of the iOS app — a quick chip, «Повторить» (#655). */
    private createRecord?: CreateTransactionUseCase,
    /** What a phrase did not write, for its repeat (#440). */
    private leftovers?: CaptureLeftoversStore,
    /** The assistant: a phrase that is a command over past records is its, not a record (#896). */
    private commands?: CaptureCommands
  ) {}

  async capture(request: QuickCaptureRequest): Promise<QuickCaptureResult> {
    return this.once(request.userId, request.clientId, () => this.captureOnce(request));
  }

  /**
   * A card payment from Apple Pay, written as it came (FT-176): the same repeats and time of input as a phrase, and no
   * parser — only the category is chosen, by the merchant.
   */
  async capturePayment(request: PaymentCaptureRequest): Promise<QuickCaptureResult> {
    return this.once(request.userId, request.clientId, () => this.capturePaymentOnce(request));
  }

  /**
   * A record the iOS app sends ready (#655): a quick chip of a frequent expense, «Повторить» (#663). Written exactly as
   * it came — the category and the account are the user's choice — with the same repeats and time of input as a phrase.
   */
  async captureRecord(request: ReadyRecordCaptureRequest): Promise<QuickCaptureResult> {
    return this.once(request.userId, request.clientId, () => this.captureRecordOnce(request));
  }

  /**
   * A retry that arrives while the first request is still being written (a client timeout) waits for it: two parses of
   * one text may differ, and their records must not mix (FT-106).
   */
  private once(userId: string, clientId: string | undefined, capture: () => Promise<QuickCaptureResult>): Promise<QuickCaptureResult> {
    if (!clientId) return capture();
    const key = `${userId}\u0000${clientId}`;
    const running = this.inFlight.get(key);
    if (running) return running.then(result => ({ ...result, repeated: true }));
    const first = capture().finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, first);
    return first;
  }

  private async capturePaymentOnce(request: PaymentCaptureRequest): Promise<QuickCaptureResult> {
    const text = request.merchant ?? '';
    const earlier = await this.earlierRecords(request.userId, request.clientId);
    // The clientId may be a phrase's or a form's too: the answer says where the record found came from
    if (earlier) return { ...buildResult(text, earlier[0].source ?? APPLE_PAY_SOURCE, earlier.map(capturedFromRecord)), repeated: true };

    if (!this.recordPayment) throw ErrorFactory.configuration('Payments are not wired into quick capture');
    const written = await this.recordPayment.execute({
      userId: request.userId,
      userName: request.userName,
      amountMinor: request.amountMinor,
      currency: request.currency,
      merchant: request.merchant,
      accountName: request.accountName,
      clientId: request.clientId,
      ...(request.needsReview ? { needsReview: true } : {}),
      ...(request.pendingReason ? { pendingReason: request.pendingReason, paidAt: request.capturedAt ?? this.now() } : {}),
      ...(request.walletAmount ? { walletAmount: request.walletAmount } : {}),
      // Checked after the repeat, as for a phrase (FT-175)
      date: request.capturedAt ? this.dayOfCapturedAt(request.capturedAt) : todayDateOnly(this.now()),
    });
    if (!written.success) throw written.error;

    const result = buildResult(text, APPLE_PAY_SOURCE, [toCapturedTransaction(written.data)]);
    // The merchant and the account are the user's data: only what was given and what came out are logged
    logger.info('Payment captured', {
      currency: request.currency,
      status: result.status,
      merchant: Boolean(request.merchant),
      accountName: Boolean(request.accountName),
      needsReview: Boolean(request.needsReview),
      pendingReason: request.pendingReason ?? null,
    });
    return result;
  }

  private async captureRecordOnce(request: ReadyRecordCaptureRequest): Promise<QuickCaptureResult> {
    const earlier = await this.earlierRecords(request.userId, request.clientId);
    if (earlier) return { ...buildResult(request.note, earlier[0].source ?? IOS_SOURCE, earlier.map(capturedFromRecord)), repeated: true };

    if (!this.createRecord) throw ErrorFactory.configuration('Ready records are not wired into quick capture');
    const transaction: Transaction = {
      // The day of a split record's part (#720), else the day of the tap
      date: request.date ?? (request.capturedAt ? this.dayOfCapturedAt(request.capturedAt) : todayDateOnly(this.now())),
      category: '',
      categoryId: request.categoryId,
      description: request.note,
      ...(request.merchant ? { merchant: request.merchant } : {}),
      amount: request.amountMinor / 100,
      amountMinor: request.amountMinor,
      currency: request.currency,
      ...(request.accountId ? { accountId: request.accountId } : {}),
      source: IOS_SOURCE,
      clientId: request.clientId,
      type: request.type,
      semanticType: request.type,
      needsReview: false,
      userId: request.userId,
      userName: request.userName,
    };
    const written = await this.createRecord.execute(transaction);
    // A category or an account deleted since the phone saw it: refused (400), so the queue does not send it forever
    if (!written.success) throw written.error instanceof NotFoundError ? readyRecordGone(written.error) : written.error;

    const result = buildResult(request.note, IOS_SOURCE, [capturedFromRecord({ ...transaction, id: written.data })]);
    // The note and the amount are the user's data: only their shape is logged
    logger.info('Ready record captured', { type: request.type, currency: request.currency, hasNote: request.note.length > 0, hasMerchant: Boolean(request.merchant), account: Boolean(request.accountId) });
    return result;
  }

  /** What the first capture with this client id wrote, for its repeat (FT-106); null when there is none. */
  private async earlierRecords(userId: string, clientId: string | undefined): Promise<Transaction[] | null> {
    if (!clientId || !this.replay) return null;
    const earlier = await this.replay.findByClientId(userId, clientId);
    if (earlier.length === 0) return null;
    logger.info('Quick capture repeated', { transactions: earlier.length });
    return earlier;
  }

  /** What the first capture with this client id did not write (#440); null when it wrote all, or nothing is kept. */
  private async keptLeftovers(userId: string, clientId: string | undefined): Promise<CaptureLeftovers | null> {
    if (!clientId || !this.leftovers) return null;
    const kept = await this.leftovers.find(userId, clientId);
    if (kept) logger.info('Quick capture leftovers repeated', { notWritten: kept.notWritten.length, withoutAmount: kept.withoutAmount.length });
    return kept;
  }

  /**
   * Keeps what the phrase did not write, for its repeat (#440). Its records are in by now, so a failure here fails
   * nothing: the answer goes as it is, and a repeat answers the records alone.
   */
  private async keepLeftovers(userId: string, clientId: string, leftovers: CaptureLeftovers): Promise<void> {
    if (!this.leftovers || (leftovers.notWritten.length === 0 && leftovers.withoutAmount.length === 0)) return;
    try {
      await this.leftovers.save(userId, clientId, leftovers);
    } catch (error) {
      // The error's text may quote the SQL with the phrase's names: only its kind is logged
      logger.warn('Quick capture leftovers not kept', {
        error: error instanceof Error ? error.name : typeof error,
        notWritten: leftovers.notWritten.length,
        withoutAmount: leftovers.withoutAmount.length,
      });
    }
  }

  private async captureOnce(request: QuickCaptureRequest): Promise<QuickCaptureResult> {
    const text = request.text.trim();

    // Blank input never reaches the parser: no OpenAI call, no write.
    if (!text) {
      return buildResult('', request.source, []);
    }

    // A repeat from the offline queue answers with what the first request wrote (FT-106) and what it did not (#440)
    const earlier = await this.earlierRecords(request.userId, request.clientId);
    const kept = await this.keptLeftovers(request.userId, request.clientId);
    if (earlier || kept) return repeatResult(text, request.source, earlier ?? [], kept);

    // «удали вчерашнее такси» (#896): a command over past records goes to the assistant; one the AI does not take as a
    // command comes back null and is written as a phrase
    if (this.commands) {
      const reply = await this.commands.command({ userId: request.userId, text });
      if (!reply.success) throw reply.error;
      if (reply.data) {
        const { answer, done, confirm, choices } = reply.data;
        const assistant: CaptureAssistantReply = { answer, ...(done ? { done } : {}), ...(confirm ? { confirm } : {}), ...(choices ? { choices } : {}) };
        logger.info('Quick capture answered as a command', { source: request.source ?? 'unspecified', done: Boolean(assistant.done) });
        return { ...buildResult(text, request.source, []), ack: { title: assistant.answer, summary: '', actions: [] }, assistant };
      }
    }

    // Checked after the repeat: a capture written once is answered, whatever time its retry carries (FT-175). The bot
    // counts its day by Telegram's clock, which needs no check (FT-182)
    const today = request.capturedAt ? this.dayOfCapturedAt(request.capturedAt) : request.inputDay;

    // The source is now stored on every record (FT-103); a client that does not say is the Mini App
    const processed = await this.processTextInputUseCase.execute(text, request.userId, {
      source: request.source ?? 'miniapp',
      ...(request.clientId ? { clientId: request.clientId } : {}),
      ...(today ? { today } : {}),
    });
    const result = buildResult(
      text,
      request.source,
      processed.transactions.map(toCapturedTransaction),
      processed.notWritten,
      processed.transfers
    );
    // A transfer a repeat found made (#763): nothing new, as a repeated record
    if (processed.transfers?.length && processed.transactions.length === 0 && processed.transfers.every(transfer => transfer.repeated)) {
      result.repeated = true;
    }
    // Named without an amount (FT-123): nothing written, the bot asks how much
    if (processed.withoutAmount?.length) result.withoutAmount = processed.withoutAmount;
    if (request.clientId) {
      await this.keepLeftovers(request.userId, request.clientId, {
        notWritten: processed.notWritten ?? [],
        withoutAmount: processed.withoutAmount ?? [],
      });
    }

    // Captured text is user content, so only counts and routing metadata are logged.
    logger.info('Quick capture processed', {
      source: request.source ?? 'unspecified',
      status: result.status,
      transactions: result.transactions.length,
      withoutAmount: processed.withoutAmount?.length ?? 0,
      notWritten: processed.notWritten?.length ?? 0,
      transfers: processed.transfers?.length ?? 0,
    });

    return result;
  }

  /**
   * The day the phrase was typed (FT-175). Up to a day ahead of the server it is still the phone's time — the PC's clock
   * in WSL lags after a sleep; further ahead the phone's clock is wrong and the server's dates it. A time too old is not
   * the time of input, so the capture is refused.
   */
  private dayOfCapturedAt(capturedAt: Date): string {
    const now = this.now();
    const problem = capturedAtProblem(capturedAt, now);
    if (problem === 'too_old') throw ErrorFactory.validation(CAPTURED_AT_TOO_OLD, 'capturedAt');
    if (problem === 'ahead' || problem === 'far_ahead') {
      logger.warn('capturedAt is ahead of the server clock', {
        aheadMinutes: Math.round((capturedAt.getTime() - now.getTime()) / 60_000),
        datedBy: problem === 'ahead' ? 'capturedAt' : 'server',
      });
    }
    return captureDayOf(capturedAt, now);
  }

  /**
   * Writes an item a phrase named without an amount, with the amount of the answer to «Сколько?» (FT-123),
   * through the same pipeline as the phrase itself. A write that failed is thrown (#299), so the asker keeps its
   * question open and says the record was not written; an answer refused for what it says is in `notWritten`.
   */
  async captureWithAmount(request: AmountAnswerRequest): Promise<QuickCaptureResult> {
    const written = await this.processTextInputUseCase.executeWithAmount(
      request.item,
      request.answer,
      request.userId,
      { source: request.source ?? 'miniapp', ...(request.clientId ? { clientId: request.clientId } : {}) }
    );
    const text = `${request.item.description} ${request.answer.text}`.trim();
    // Refused for what it says: nothing written, and the reason for the asker to say
    if ('refused' in written) return buildResult(text, request.source, [], [written.refused]);
    return buildResult(text, request.source, [toCapturedTransaction(written)]);
  }
}

/** The records of the iOS app are `ios_shortcut`, set by the server (FT-155). */
const IOS_SOURCE = 'ios_shortcut' satisfies RecordSource;

function readyRecordGone(error: NotFoundError): ValidationError {
  return error.context?.resource === 'account'
    ? new ValidationError('The account is gone', 'accountId')
    : new ValidationError('The category is gone', 'categoryId');
}

/** A repeat of a phrase (FT-106): the records it wrote, and what it did not write when that is kept (#440). */
function repeatResult(
  text: string,
  source: RecordSource | undefined,
  earlier: Transaction[],
  kept: CaptureLeftovers | null
): QuickCaptureResult {
  const result = buildResult(text, source, earlier.map(capturedFromRecord), kept?.notWritten ?? []);
  if (kept?.withoutAmount.length) result.withoutAmount = kept.withoutAmount;
  return { ...result, repeated: true };
}

function buildResult(
  text: string,
  source: RecordSource | undefined,
  transactions: CapturedTransaction[],
  notWritten: CapturedNotWritten[] = [],
  transfers: CapturedTransfer[] = []
): QuickCaptureResult {
  const reasons: CaptureReviewReason[] = [];
  if (transactions.some(transaction => transaction.needsReview)) {
    reasons.push('transaction_needs_review');
  }

  return {
    status: resolveStatus(transactions, transfers.length),
    text,
    source,
    transactions,
    debts: [],
    ack: buildCaptureAck(transactions, { notWritten, transfers }),
    review: { reasons },
    ...(notWritten.length ? { notWritten } : {}),
    ...(transfers.length ? { transfers } : {}),
  };
}

function resolveStatus(transactions: CapturedTransaction[], transfers = 0): QuickCaptureStatus {
  if (transactions.length === 0) {
    // A transfer made (#763) is something written
    return transfers > 0 ? 'saved' : 'no_transaction';
  }

  return transactions.some(transaction => transaction.needsReview) ? 'needs_review' : 'saved';
}
