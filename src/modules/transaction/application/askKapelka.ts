import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { AppError, ErrorFactory, StorageError } from '../../../shared/domain/errors/AppError';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { todayDateOnly } from '../../../shared/domain/dates/dateOnly';
import { TransactionRepository } from '../domain/transactionRepository';
import { ASK_MONTHS, buildAskFacts, cleanQuestion, monthStart, QUESTION_LIMIT } from '../domain/askFacts';
import { PeriodTotalsService } from './periodTotalsService';

const logger = getLogger(LogCategory.TRANSACTION);

/** Who answers a question from the facts: the AI. A failure throws; so do the asker's AI readings spent for today (#770). */
export interface QuestionAnswerer {
  answerQuestion(question: string, facts: string, userId?: string): Promise<string>;
}

export interface AskAnswer {
  answer: string;
  /** The day the facts were counted to (YYYY-MM-DD). */
  asOf: string;
}

/** The answer when there are no records in the months the facts cover: nothing to ask the AI about. */
export const NO_RECORDS_ANSWER = 'Пока нет записей за последние полгода — спросить не о чем.';

/**
 * «Спросить Kapelka» (roadmap №9): a question about the user's own money, answered by the AI from the facts of the
 * last six months (`buildAskFacts`). The log keeps counts only — never the question, the facts or the answer.
 */
export class AskKapelkaUseCase {
  constructor(
    private repository: TransactionRepository,
    private periodTotals: PeriodTotalsService,
    private answerer: QuestionAnswerer,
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
      const answer = (await this.answerer.answerQuestion(question, facts, input.userId)).trim();
      logger.info('Answered a question', { recordCount: records.length, questionLength: question.length, answerLength: answer.length });
      return ResultHelper.success({ answer, asOf: today });
    } catch (error) {
      if (error instanceof AppError) return ResultHelper.failure(error);
      logger.error('Failed to answer a question', error as Error);
      return ResultHelper.failure(new StorageError('Failed to answer a question'));
    }
  }
}
