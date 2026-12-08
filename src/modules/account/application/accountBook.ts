import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { NotFoundError, ValidationError } from '../../../shared/domain/errors/AppError';
import { convertUsdToUzsMinor } from '../../../shared/domain/money/money';
import { todayDateOnly } from '../../../shared/domain/dates/dateOnly';
import { AccountResolutionInput, AccountResolver, ResolvedAccount } from '../../transaction/domain/accountResolver';
import { Account, AccountWithBalance, DEFAULT_ACCOUNT, accountNameKey, starterAccountId } from '../domain/account';
import { AccountRepository } from '../domain/accountRepository';
import { FIRST_LAUNCH_ACCOUNTS, FirstLaunchAccount, firstLaunchAccountId, firstLaunchSortOrder } from '../domain/firstLaunch';
import { EffectiveRate, EffectiveRateProvider } from '../domain/fxRate';

/** The user's default account id from settings (FT-098), or null. */
export type DefaultAccountSource = (userId: string) => Promise<string | null>;

/** What the book reads from other modules (createModules()): the default account from settings, the USD rate. */
export interface AccountBookPorts {
  defaultAccount?: DefaultAccountSource;
  rates?: EffectiveRateProvider;
}

export interface AccountsSummary {
  accounts: AccountWithBalance[];
  /** Sum of visible accounts in сум (minor units); dollars at the effective rate, rounded to whole сум. */
  totalMinor: number;
  /** The rate dollars were converted at; null when there is no rate or no visible dollar account. */
  rate: EffectiveRate | null;
  /** True when a visible dollar account could not be counted because no rate is known yet. */
  missingRate: boolean;
}

/**
 * Balances and the total (money-model «Остаток счёта»): each account's opening balance plus its change since opening
 * (`AccountRepository.balanceChanges`); the visible ones summed in сум, dollars at the rate given, rounded to whole сум,
 * left out without one. One formula for Home (`summary`) and for the checks of `GET /api/sync` (#480), which read the
 * accounts without creating «Карта».
 */
export function summarizeAccounts(
  accounts: Account[],
  changes: ReadonlyMap<string, number>,
  rate: EffectiveRate | null
): AccountsSummary {
  const withBalances = accounts.map(account => ({
    ...account,
    balanceMinor: account.openingBalanceMinor + (changes.get(account.id) ?? 0),
  }));

  const visible = withBalances.filter(account => !account.isHidden);
  const hasUsd = visible.some(account => account.currency === 'USD');
  const usedRate = hasUsd ? rate : null;

  let totalMinor = 0;
  for (const account of visible) {
    if (account.currency === 'UZS') totalMinor += account.balanceMinor;
    else if (usedRate) totalMinor += convertUsdToUzsMinor(account.balanceMinor, usedRate.rateMinor);
  }
  // Only a dollar balance that is not zero is left out without a rate: a dollar account at 0 changes no total
  const usdLeftOut = visible.some(account => account.currency === 'USD' && account.balanceMinor !== 0);
  return { accounts: withBalances, totalMinor, rate: usedRate, missingRate: usdLeftOut && !usedRate };
}

function toResolved(account: Account, matchedBy: ResolvedAccount['matchedBy']): ResolvedAccount {
  return { id: account.id, name: account.name, currency: account.currency, matchedBy };
}

/** Whether the account's name stands in the text as a word or phrase («с Humo», «Наличные»). */
function namedIn(text: string, account: Account): boolean {
  const name = accountNameKey(account.name);
  if (!name) return false;
  const haystack = ` ${accountNameKey(text).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  return haystack.includes(` ${name.replace(/[^\p{L}\p{N}]+/gu, ' ')} `);
}

/**
 * The first-launch account (FT-109) a captured record asks for and the user never had — hidden ones count as had, so
 * an account put away stays away: «нал» in сум without any cash account in сум brings «Наличные», «$» without any
 * dollar account «Доллары». Null when the record needs none of them.
 */
function missingFirstLaunchAccount(accounts: Account[], input: AccountResolutionInput): FirstLaunchAccount | null {
  const slot = input.currency === 'USD' ? 'usd' : input.kind === 'cash' ? 'cash' : null;
  const row = FIRST_LAUNCH_ACCOUNTS.find(account => account.slot === slot);
  if (!row) return null;
  const had = row.slot === 'usd'
    ? accounts.some(account => account.currency === 'USD')
    : accounts.some(account => account.currency === row.currency && account.kind === row.kind);
  return had ? null : row;
}

/**
 * The user's accounts (FT-101): «Карта» is created on first need, balances are computed on read
 * (money-model «Остаток счёта»), and every new record gets an account.
 */
export class AccountBook implements AccountResolver {
  /** `ports` is read on each call, so a test may change it after the book is made. */
  constructor(private repository: AccountRepository, private ports: AccountBookPorts = {}) {}

  /**
   * All of the user's accounts, hidden included; «Карта» is created for a user without any. Its id comes
   * from the user (`starterAccountId`), so concurrent first requests end up with one «Карта»: the
   * insert that loses the race is skipped (FT-140).
   */
  async accountNames(userId: string): Promise<string[]> {
    return (await this.listForUser(userId)).map(account => account.name);
  }

  async listForUser(userId: string): Promise<Account[]> {
    const accounts = await this.repository.findByUserId(userId);
    if (accounts.length > 0) return accounts;
    await this.repository.createIfMissing({
      id: starterAccountId(userId),
      userId,
      ...DEFAULT_ACCOUNT,
      openingBalanceMinor: 0,
      openingDate: todayDateOnly(),
      openingAt: null,
      isHidden: false,
      sortOrder: 10,
    });
    const created = await this.repository.findByUserId(userId);
    if (created.length === 0) throw new Error(`Starter account for user ${userId} not created`);
    return created;
  }

  /** Accounts with balances, and the total of the visible ones in сум. */
  async summary(userId: string): Promise<AccountsSummary> {
    const accounts = await this.listForUser(userId);
    const changes = await this.repository.balanceChanges(userId);
    const hasUsd = accounts.some(account => !account.isHidden && account.currency === 'USD');
    const rate = hasUsd && this.ports.rates ? await this.ports.rates.effectiveUsdRate(userId) : null;
    return summarizeAccounts(accounts, changes, rate);
  }

  /**
   * The account a new record is written to (FT-101, FT-103): the one picked; else, among visible
   * accounts in the record's currency, the one of exactly the given name (FT-176), one named in the text, then one of the kind the text names
   * («нал», «картой»), preferring the default; else the default account, else the first visible.
   * Without an account in the currency («55$» and no dollar account) the default is returned and the
   * caller sees the mismatch.
   */
  async resolveForRecord(input: AccountResolutionInput): Promise<Result<ResolvedAccount>> {
    let accounts = await this.listForUser(input.userId);
    if (input.createMissing && !input.accountId) {
      const missing = missingFirstLaunchAccount(accounts, input);
      if (missing) {
        await this.repository.createIfMissing({
          id: firstLaunchAccountId(input.userId, missing.slot),
          userId: input.userId,
          name: missing.name,
          kind: missing.kind,
          currency: missing.currency,
          openingBalanceMinor: 0,
          openingDate: todayDateOnly(),
          openingAt: null,
          isHidden: false,
          sortOrder: firstLaunchSortOrder(FIRST_LAUNCH_ACCOUNTS.indexOf(missing)),
        });
        accounts = await this.repository.findByUserId(input.userId);
      }
    }

    if (input.accountId) {
      const picked = accounts.find(account => account.id === input.accountId);
      if (!picked) return ResultHelper.failure(new NotFoundError('Account', input.accountId));
      if (picked.isHidden) {
        return ResultHelper.failure(new ValidationError(`Account «${picked.name}» is hidden`, 'accountId'));
      }
      return ResultHelper.success(toResolved(picked, 'picked'));
    }

    const visible = accounts.filter(account => !account.isHidden);
    const defaultId = this.ports.defaultAccount ? await this.ports.defaultAccount(input.userId) : null;
    const fallback = visible.find(account => account.id === defaultId) ?? visible[0];
    if (!fallback) {
      return ResultHelper.failure(new ValidationError('No visible account to record into', 'accountId'));
    }

    const inCurrency = input.currency ? visible.filter(account => account.currency === input.currency) : visible;
    const preferDefault = (candidates: Account[]) => candidates.find(account => account.id === fallback.id) ?? candidates[0];

    const exact = input.name ? inCurrency.find(account => accountNameKey(account.name) === accountNameKey(input.name!)) : undefined;
    if (exact) return ResultHelper.success(toResolved(exact, 'name'));

    const byName = input.text ? inCurrency.find(account => namedIn(input.text!, account)) : undefined;
    if (byName) return ResultHelper.success(toResolved(byName, 'name'));

    const ofKind = input.kind ? inCurrency.filter(account => account.kind === input.kind) : [];
    if (ofKind.length > 0) return ResultHelper.success(toResolved(preferDefault(ofKind), 'kind'));

    if (input.currency && inCurrency.length > 0 && !inCurrency.includes(fallback)) {
      return ResultHelper.success(toResolved(preferDefault(inCurrency), 'currency'));
    }
    return ResultHelper.success(toResolved(fallback, 'default'));
  }

  /**
   * Whether the id can be the user's default account: one of their visible accounts in сум (FT-149). A record with «$»
   * goes to a dollar account by its currency anyway, so a dollar default would only ever be skipped.
   */
  async canBeDefaultAccount(userId: string, accountId: string): Promise<boolean> {
    const accounts = await this.listForUser(userId);
    return accounts.some(account => account.id === accountId && !account.isHidden && account.currency === 'UZS');
  }
}
