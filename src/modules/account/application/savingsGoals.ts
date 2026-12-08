import { randomUUID } from 'crypto';
import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { isFieldsObject } from '../../../shared/domain/types/fieldsObject';
import { AppError, NotFoundError, StorageError, ValidationError } from '../../../shared/domain/errors/AppError';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { isValidDateOnly } from '../../../shared/domain/dates/dateOnly';
import { AccountRepository } from '../domain/accountRepository';
import {
  SAVINGS_GOALS_MAX,
  SAVINGS_GOAL_MAX_MINOR,
  SAVINGS_GOAL_NAME_MAX_LENGTH,
  SavingsGoal,
  SavingsGoalRepository,
} from '../domain/savingsGoal';

const logger = getLogger(LogCategory.TRANSACTION);

/** A goal as the API shows it. */
export interface SavingsGoalView {
  id: string;
  name: string;
  targetMinor: number;
  currency: string;
  accountId: string | null;
  savedMinor: number;
  dueOn: string | null;
  sortOrder: number;
}

function view(goal: SavingsGoal): SavingsGoalView {
  const { id, name, targetMinor, currency, accountId, savedMinor, dueOn, sortOrder } = goal;
  return { id, name, targetMinor, currency, accountId, savedMinor, dueOn, sortOrder };
}

const FIELDS = ['name', 'targetMinor', 'currency', 'accountId', 'savedMinor', 'dueOn'];

type Fields = Partial<Pick<SavingsGoal, 'name' | 'targetMinor' | 'currency' | 'accountId' | 'savedMinor' | 'dueOn'>>;

/**
 * «Цели» (roadmap №10): the user's savings goals. With an account the goal takes its currency, and what is saved is
 * the account's balance, counted where it is shown; without one, `savedMinor` is what the user put aside. The log gets
 * counts only — never a name or an amount.
 */
export class SavingsGoalBook {
  constructor(private repository: SavingsGoalRepository, private accounts: AccountRepository) {}

  async list(userId: string): Promise<Result<SavingsGoalView[]>> {
    try {
      return ResultHelper.success((await this.repository.findByUserId(userId)).map(view));
    } catch (error) {
      logger.error('Failed to list savings goals', error as Error);
      return ResultHelper.failure(new StorageError('Failed to list savings goals'));
    }
  }

  async create(userId: string, body: unknown): Promise<Result<SavingsGoalView, AppError>> {
    const fields = await this.check(userId, body, true);
    if (!fields.success) return fields;
    try {
      const goals = await this.repository.findByUserId(userId);
      if (goals.length >= SAVINGS_GOALS_MAX) {
        return ResultHelper.failure(new ValidationError(`At most ${SAVINGS_GOALS_MAX} goals`));
      }
      const created = await this.repository.create({
        id: randomUUID(),
        userId,
        name: fields.data.name!,
        targetMinor: fields.data.targetMinor!,
        currency: fields.data.currency ?? 'UZS',
        accountId: fields.data.accountId ?? null,
        savedMinor: fields.data.accountId ? 0 : fields.data.savedMinor ?? 0,
        dueOn: fields.data.dueOn ?? null,
        sortOrder: (goals.reduce((max, goal) => Math.max(max, goal.sortOrder), 0)) + 10,
      });
      logger.info('Savings goal created', { goals: goals.length + 1 });
      return ResultHelper.success(view(created));
    } catch (error) {
      logger.error('Failed to create a savings goal', error as Error);
      return ResultHelper.failure(new StorageError('Failed to create a savings goal'));
    }
  }

  async update(userId: string, id: string, body: unknown): Promise<Result<SavingsGoalView, AppError>> {
    try {
      const goal = await this.repository.findById(id);
      if (!goal || goal.userId !== userId) return ResultHelper.failure(new NotFoundError('Savings goal', id));
      const fields = await this.check(userId, body, false);
      if (!fields.success) return fields;
      const changes = { ...fields.data };
      // Saved by hand only without an account: with one the balance is what is saved
      if (changes.accountId) changes.savedMinor = 0;
      const accountId = 'accountId' in changes ? changes.accountId : goal.accountId;
      if (accountId && changes.savedMinor) {
        return ResultHelper.failure(new ValidationError('savedMinor is the account balance for a goal with an account', 'savedMinor'));
      }
      const updated = await this.repository.update(id, changes);
      logger.info('Savings goal updated');
      return ResultHelper.success(view(updated));
    } catch (error) {
      logger.error('Failed to update a savings goal', error as Error);
      return ResultHelper.failure(new StorageError('Failed to update a savings goal'));
    }
  }

  async remove(userId: string, id: string): Promise<Result<{ id: string }, AppError>> {
    try {
      const goal = await this.repository.findById(id);
      if (!goal || goal.userId !== userId) return ResultHelper.failure(new NotFoundError('Savings goal', id));
      await this.repository.delete(id);
      logger.info('Savings goal deleted');
      return ResultHelper.success({ id });
    } catch (error) {
      logger.error('Failed to delete a savings goal', error as Error);
      return ResultHelper.failure(new StorageError('Failed to delete a savings goal'));
    }
  }

  /** The fields of a body, each checked; a new goal needs a name and a target. */
  private async check(userId: string, body: unknown, isNew: boolean): Promise<Result<Fields, AppError>> {
    if (!isFieldsObject(body)) return ResultHelper.failure(new ValidationError('Send an object { name, targetMinor }'));
    const unknown = Object.keys(body).filter(key => !FIELDS.includes(key));
    if (unknown.length > 0) {
      return ResultHelper.failure(new ValidationError(`${unknown.join(', ')} cannot be set`, unknown[0]));
    }
    if (!isNew && Object.keys(body).length === 0) {
      return ResultHelper.failure(new ValidationError(`Send any of ${FIELDS.join(', ')}`));
    }
    const fields: Fields = {};
    if (body.name !== undefined || isNew) {
      const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
      if (!name) return ResultHelper.failure(new ValidationError('name is required', 'name'));
      if (name.length > SAVINGS_GOAL_NAME_MAX_LENGTH) {
        return ResultHelper.failure(new ValidationError(`name must be at most ${SAVINGS_GOAL_NAME_MAX_LENGTH} characters`, 'name'));
      }
      fields.name = name;
    }
    if (body.targetMinor !== undefined || isNew) {
      if (!isAmount(body.targetMinor, 1)) {
        return ResultHelper.failure(new ValidationError('targetMinor must be a whole number of minor units above zero', 'targetMinor'));
      }
      fields.targetMinor = body.targetMinor;
    }
    if (body.savedMinor !== undefined) {
      if (!isAmount(body.savedMinor, 0)) {
        return ResultHelper.failure(new ValidationError('savedMinor must be a whole number of minor units', 'savedMinor'));
      }
      fields.savedMinor = body.savedMinor;
    }
    if (body.dueOn !== undefined) {
      if (body.dueOn !== null && !isValidDateOnly(body.dueOn)) {
        return ResultHelper.failure(new ValidationError('dueOn must be YYYY-MM-DD or null', 'dueOn'));
      }
      fields.dueOn = body.dueOn;
    }
    if (body.currency !== undefined) {
      if (body.currency !== 'UZS' && body.currency !== 'USD') {
        return ResultHelper.failure(new ValidationError('currency must be UZS or USD', 'currency'));
      }
      fields.currency = body.currency;
    }
    if (body.accountId !== undefined) {
      if (body.accountId === null) {
        fields.accountId = null;
      } else {
        const account = typeof body.accountId === 'string' ? await this.accounts.findById(body.accountId) : null;
        if (!account || account.userId !== userId) {
          return ResultHelper.failure(new NotFoundError('Account', typeof body.accountId === 'string' ? body.accountId : ''));
        }
        fields.accountId = account.id;
        // The account's money is what is saved: its currency is the goal's
        fields.currency = account.currency;
      }
    }
    return ResultHelper.success(fields);
  }
}

function isAmount(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= SAVINGS_GOAL_MAX_MINOR;
}
