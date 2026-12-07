/**
 * «Цели» (roadmap №10): how much to save, by when. Saved is the balance of `accountId` (counted where it is shown), or,
 * without an account, `savedMinor` the user put aside by hand.
 */
export interface SavingsGoal {
  id: string;
  userId: string;
  name: string;
  targetMinor: number;
  /** `UZS` or `USD`: the account's currency when there is one. */
  currency: string;
  accountId: string | null;
  savedMinor: number;
  /** `YYYY-MM-DD`; null — no date. */
  dueOn: string | null;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

export const SAVINGS_GOAL_NAME_MAX_LENGTH = 40;
/** A goal under 10 trillion сум: the plan's cap (`MONTH_PLAN_MAX_MINOR`). */
export const SAVINGS_GOAL_MAX_MINOR = 1_000_000_000_000;
/** More goals than this is a list, not goals. */
export const SAVINGS_GOALS_MAX = 20;

export interface SavingsGoalRepository {
  findByUserId(userId: string): Promise<SavingsGoal[]>;
  findById(id: string): Promise<SavingsGoal | null>;
  create(goal: Omit<SavingsGoal, 'createdAt' | 'updatedAt'>): Promise<SavingsGoal>;
  update(id: string, changes: Partial<Pick<SavingsGoal, 'name' | 'targetMinor' | 'accountId' | 'currency' | 'savedMinor' | 'dueOn'>>): Promise<SavingsGoal>;
  delete(id: string): Promise<void>;
}
