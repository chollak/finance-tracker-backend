import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { AppError, ErrorFactory, StorageError } from '../../../shared/domain/errors/AppError';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { todayDateOnly } from '../../../shared/domain/dates/dateOnly';
import { TransactionRepository } from '../domain/transactionRepository';
import { ASK_MONTHS, buildAskFacts, cleanQuestion, monthStart, QUESTION_LIMIT } from '../domain/askFacts';
import { PeriodTotalsService } from './periodTotalsService';
import { AssistantRequest, AssistantTurn } from '../domain/assistantCommand';
import { AssistantAction, AssistantCommands, AssistantOutcome } from './assistantCommands';

const logger = getLogger(LogCategory.TRANSACTION);

/**
 * The AI of the assistant (#896): answers a question from the facts, or turns a command into a target and changes. A
 * failure throws; so do the asker's AI readings spent for today (#770).
 */
export interface QuestionAnswerer {
  assist(request: AssistantRequest): Promise<AssistantTurn>;
}

export interface AskAnswer extends AssistantOutcome {
  answer: string;
  /** The day the facts were counted to (YYYY-MM-DD). */
  asOf: string;
}

/** The answer when there are no records in the months the facts cover: nothing to ask the AI about. */
export const NO_RECORDS_ANSWER = 'Пока нет записей за последние полгода — спросить не о чем.';

/**
 * «Спросить Kapelka» (roadmap №9): a question about the user's own money, answered by the AI from the facts of the
 * last six months (`buildAskFacts`); since #896 also a command — change or delete past records — that the
 * `AssistantCommands` carry out among the person's own records. The log keeps counts only — never the question, the
 * facts or the answer.
 */
export class AskKapelkaUseCase {
  constructor(
    private repository: TransactionRepository,
    private periodTotals: PeriodTotalsService,
    private answerer: QuestionAnswerer,
    private commands: AssistantCommands,
    private now: () => Date = () => new Date()
  ) {}

  async execute(input: { userId: string; question: unknown }): Promise<Result<AskAnswer>> {
    const question = cleanQuestion(input.question);
    if (!question) {
      return ResultHelper.failure(ErrorFactory.validation(`question must be 1–${QUESTION_LIMIT} characters`, 'question'));
    }
    const today = todayDateOnly(this.now());
    try {
      const records = await this.repository.getByUserIdAndDateRange(input.userId, monthStart(today, ASK_MONTHS - 1), today);
      if (records.length === 0) return ResultHelper.success({ answer: NO_RECORDS_ANSWER, asOf: today });
      const usdRateMinor = await this.periodTotals.usdRateFor(input.userId, records);
      const facts = buildAskFacts({ records, today, usdRateMinor });
      const turn = await this.answerer.assist({ question, facts, today, userId: input.userId });
      if (turn.kind !== 'answer') {
        const reply = await this.commands.run(turn, records, input.userId, today);
        if (!reply.success) return ResultHelper.failure(reply.error);
        const { text, ...outcome } = reply.data;
        return ResultHelper.success({ answer: text, asOf: today, ...outcome });
      }
      const answer = turn.text.trim();
      logger.info('Answered a question', { recordCount: records.length, questionLength: question.length, answerLength: answer.length });
      return ResultHelper.success({ answer, asOf: today });
    } catch (error) {
      if (error instanceof AppError) return ResultHelper.failure(error);
      logger.error('Failed to answer a question', error as Error);
      return ResultHelper.failure(new StorageError('Failed to answer a question'));
    }
  }

  /** An action of a reply the person confirmed, chose or undoes (`POST /api/ask/apply`). */
  async apply(input: { userId: string; action: AssistantAction }): Promise<Result<AskAnswer>> {
    const today = todayDateOnly(this.now());
    try {
      const reply = await this.commands.apply(input.userId, input.action, today);
      if (!reply.success) return ResultHelper.failure(reply.error);
      logger.info('Assistant action applied', { kind: input.action.kind });
      const { text, ...outcome } = reply.data;
      return ResultHelper.success({ answer: text, asOf: today, ...outcome });
    } catch (error) {
      if (error instanceof AppError) return ResultHelper.failure(error);
      logger.error('Failed to apply an assistant action', error as Error);
      return ResultHelper.failure(new StorageError('Failed to apply an assistant action'));
    }
  }
}
