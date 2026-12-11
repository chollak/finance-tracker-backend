import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { isFieldsObject } from '../../../shared/domain/types/fieldsObject';
import { NotFoundError, StorageError, ValidationError } from '../../../shared/domain/errors/AppError';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { merchantKey } from '../../voiceProcessing/domain/lessonWords';
import { matchMerchantRule } from '../../voiceProcessing/domain/merchantRuleMatch';
import { Category } from '../domain/category';
import { MERCHANT_RULE_NAME_MAX_LENGTH, MerchantRule, MerchantRuleRepository } from '../domain/merchantRule';
import { CategoryCatalog } from './categoryCatalog';

const logger = getLogger(LogCategory.TRANSACTION);

/** A rule as the API shows it. */
export interface MerchantRuleView {
  merchant: string;
  merchantKey: string;
  categoryId: string;
  updatedAt: string;
}

function view(rule: MerchantRule): MerchantRuleView {
  return {
    merchant: rule.merchant,
    merchantKey: rule.merchantKey,
    categoryId: rule.categoryId,
    updatedAt: rule.updatedAt.toISOString(),
  };
}

/**
 * «Магазин → категория» (roadmap №4): the user's rules, and the category a rule gives a merchant — only a visible
 * expense category of the user; a rule whose category was hidden gives nothing until it is shown again. The log gets
 * counts only, never a merchant (#269).
 */
export class MerchantRuleBook {
  constructor(private repository: MerchantRuleRepository, private catalog: CategoryCatalog) {}

  async list(userId: string): Promise<Result<MerchantRuleView[]>> {
    try {
      return ResultHelper.success((await this.repository.findByUserId(userId)).map(view));
    } catch (error) {
      logger.error('Failed to list merchant rules', error as Error);
      return ResultHelper.failure(new StorageError('Failed to list merchant rules'));
    }
  }

  /** `PUT /api/merchant-rules` `{ merchant, categoryId }`: the merchant's rule, new or replaced. */
  async put(userId: string, body: unknown): Promise<Result<MerchantRuleView>> {
    if (!isFieldsObject(body)) {
      return ResultHelper.failure(new ValidationError('Send an object { merchant, categoryId }'));
    }
    const unknown = Object.keys(body).filter(key => key !== 'merchant' && key !== 'categoryId');
    if (unknown.length > 0) {
      return ResultHelper.failure(new ValidationError(`${unknown.join(', ')} cannot be set`, unknown[0]));
    }
    const merchant = typeof body.merchant === 'string' ? body.merchant.trim().replace(/\s+/g, ' ') : '';
    if (!merchant) return ResultHelper.failure(new ValidationError('merchant is required', 'merchant'));
    if (merchant.length > MERCHANT_RULE_NAME_MAX_LENGTH) {
      return ResultHelper.failure(
        new ValidationError(`merchant must be at most ${MERCHANT_RULE_NAME_MAX_LENGTH} characters`, 'merchant')
      );
    }
    const key = merchantKey(merchant);
    if (!key) return ResultHelper.failure(new ValidationError('merchant has no words to know it by', 'merchant'));
    if (typeof body.categoryId !== 'string' || !body.categoryId) {
      return ResultHelper.failure(new ValidationError('categoryId is required', 'categoryId'));
    }
    try {
      const categories = await this.catalog.listForUser(userId);
      const category = categories.find(candidate => candidate.id === body.categoryId);
      if (!category) return ResultHelper.failure(new NotFoundError('Category', body.categoryId));
      if (category.type !== 'expense') {
        return ResultHelper.failure(new ValidationError('A rule takes an expense category', 'categoryId'));
      }
      if (category.isHidden) {
        return ResultHelper.failure(new ValidationError('The category is hidden', 'categoryId'));
      }
      const saved = await this.repository.put({ userId, merchantKey: key, merchant, categoryId: category.id });
      logger.info('Merchant rule saved');
      return ResultHelper.success(view(saved));
    } catch (error) {
      logger.error('Failed to save a merchant rule', error as Error);
      return ResultHelper.failure(new StorageError('Failed to save a merchant rule'));
    }
  }

  /** `DELETE /api/merchant-rules/:key`. */
  async remove(userId: string, key: string): Promise<Result<{ merchantKey: string }>> {
    try {
      const deleted = await this.repository.delete(userId, key);
      if (!deleted) return ResultHelper.failure(new NotFoundError('Merchant rule'));
      logger.info('Merchant rule deleted');
      return ResultHelper.success({ merchantKey: key });
    } catch (error) {
      logger.error('Failed to delete a merchant rule', error as Error);
      return ResultHelper.failure(new StorageError('Failed to delete a merchant rule'));
    }
  }

  /** The visible expense category of the user's rule for `merchantKey` → category id; hidden or gone ones left out. */
  async rulesOf(userId: string): Promise<ReadonlyMap<string, string>> {
    const [rules, categories] = await Promise.all([this.repository.findByUserId(userId), this.catalog.listForUser(userId)]);
    const usable = new Map(categories.filter(isUsable).map(category => [category.id, category]));
    return new Map(rules.filter(rule => usable.has(rule.categoryId)).map(rule => [rule.merchantKey, rule.categoryId]));
  }

  /** The category the user's rule gives this merchant (`matchMerchantRule`, #918); null without one. */
  async categoryFor(userId: string, merchant: string): Promise<Category | null> {
    if (!merchantKey(merchant)) return null;
    const rules = await this.repository.findByUserId(userId);
    if (rules.length === 0) return null;
    const categoryId = matchMerchantRule(new Map(rules.map(rule => [rule.merchantKey, rule.categoryId])), merchant);
    if (!categoryId) return null;
    const categories = await this.catalog.listForUser(userId);
    return categories.find(category => category.id === categoryId && isUsable(category)) ?? null;
  }
}

function isUsable(category: Category): boolean {
  return category.type === 'expense' && !category.isHidden;
}
