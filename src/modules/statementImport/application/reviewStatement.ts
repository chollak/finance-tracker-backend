import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { AppError, NotFoundError } from '../../../shared/domain/errors/AppError';
import { errorFields, getLogger, LogCategory } from '../../../shared/application/logging';
import { parseReviewRequest } from '../domain/reviewRequest';
import { reviewStatement } from '../domain/reviewStatement';
import { StatementReviewSources } from '../domain/reviewSources';
import { StatementImportLedger } from '../domain/statementLedger';
import { StatementReview } from '../domain/statementReview';

const logger = getLogger(LogCategory.TRANSACTION);

/**
 * The review of a statement (#625): what of its operations is already in Kapelka, what is new, what moves money
 * between the user's accounts, what to ask. Reads only. A card mapped to an account that is not the user's is 404, as
 * on every route of accounts. The log gets counts of the groups — never amounts, shops or cards (#269).
 */
export class ReviewStatementUseCase {
  constructor(private sources: StatementReviewSources, private ledger: StatementImportLedger) {}

  async execute(input: { userId: string; body: unknown }): Promise<Result<StatementReview, AppError>> {
    const request = parseReviewRequest(input.body);
    if (request instanceof AppError) return ResultHelper.failure(request);

    const accounts = await this.sources.accounts(input.userId);
    const foreign = request.cards.find(card => !accounts.some(account => account.id === card.accountId));
    if (foreign) return ResultHelper.failure(new NotFoundError('Account', foreign.accountId));

    const [records, moves, categories, learnedMerchants, merchantRules, links, linkedOperations] = await Promise.all([
      this.sources.records(input.userId),
      this.sources.moves(input.userId),
      this.sources.categories(input.userId),
      this.learnedMerchants(input.userId),
      this.merchantRules(input.userId),
      this.ledger.findImported(input.userId, request.operations.map(operation => operation.externalId)),
      this.ledger.linkedRecordOperations?.(input.userId) ?? Promise.resolve(new Map<string, Set<string>>()),
    ]);
    const review = reviewStatement(request, {
      accounts, records, moves, categories, learnedMerchants, merchantRules, links, linkedOperations,
    });
    const { summary } = review;
    logger.info('Statement reviewed', {
      operations: summary.operations,
      already: summary.already.count,
      new: summary.new.count,
      transfer: summary.transfer.count,
      ask: summary.ask.count,
      skip: summary.skip.count,
    });
    return ResultHelper.success(review);
  }

  /** The user's rules «магазин → категория» (roadmap №4); when they cannot be read, the review guesses without them. */
  private async merchantRules(userId: string): Promise<ReadonlyMap<string, string>> {
    if (!this.sources.merchantRules) return new Map();
    try {
      return await this.sources.merchantRules(userId);
    } catch (error) {
      logger.warn('Merchant rules could not be read; the statement is reviewed without them', errorFields(error));
      return new Map();
    }
  }

  /** Learned merchants are a file of patterns: when it cannot be read, the review guesses without them. */
  private async learnedMerchants(userId: string): Promise<ReadonlyMap<string, string>> {
    try {
      return await this.sources.learnedMerchants(userId);
    } catch (error) {
      logger.warn('Learned merchants could not be read; the statement is reviewed without them', errorFields(error));
      return new Map();
    }
  }
}
