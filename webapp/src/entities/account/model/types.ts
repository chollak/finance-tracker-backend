import type { ApiSchema } from '@/shared/api';
import type { Currency } from '@/shared/lib/money';

/**
 * An account with its balance, as `GET /api/accounts` returns it (FT-101, docs/api/openapi.yaml «Account»), without
 * what only the server reads: the owner and the moment of the first launch (FT-163, `countsInBalance` carries it).
 */
export type Account = Omit<ApiSchema<'Account'>, 'userId' | 'openingAt'>;

/** `GET /api/accounts`: every account, hidden too, and the total of the visible ones. */
export type AccountsOverview = Omit<ApiSchema<'AccountsOverview'>, 'accounts'> & { accounts: Account[] };

/** What `PATCH /api/accounts/:id` takes (FT-101, FT-118): a new currency with the balance entered again. */
export type AccountPatch =
  | { name?: string; isHidden?: boolean }
  | { name?: string; currency: Currency; openingBalanceMinor: number };

/** `POST /api/accounts`: «Сколько на нём сейчас» is the opening balance today, not income. */
export type NewAccount = ApiSchema<'NewAccount'>;

/** A transfer, an exchange or an adjustment (FT-104, docs/pastel/api.md «Перемещения»), without the owner and the capture's id. */
export type AccountMove = Omit<ApiSchema<'AccountMove'>, 'userId' | 'clientId'>;

/** `POST /api/moves` from the transfer form (FT-119): one currency is a transfer, two currencies an exchange. */
export type NewMove =
  | { kind: 'transfer'; fromAccountId: string; toAccountId: string; amountMinor: number }
  | { kind: 'exchange'; fromAccountId: string; toAccountId: string; fromAmountMinor: number; toAmountMinor: number };

export type RecordOperation = ApiSchema<'RecordOperation'>;
export type MoveOperation = Omit<ApiSchema<'MoveOperation'>, 'move'> & { move: AccountMove };
export type AccountOperation = RecordOperation | MoveOperation;

/** `GET /api/accounts/:id/operations`: the account with its balance and its operations by day, newest first. */
export type AccountOperations = Omit<ApiSchema<'AccountOperations'>, 'account' | 'days' | 'earlierDate'> & {
  /** `hasOperations`: records or moves, deleted ones too — the currency can no longer change (FT-118). */
  account: Account & { hasOperations: boolean };
  days: Array<{ date: string; operations: AccountOperation[] }>;
  /** Asked with `from`: the day of the newest operation before it, where the next window back ends; null — none. */
  earlierDate?: ApiSchema<'AccountOperations'>['earlierDate'];
};
