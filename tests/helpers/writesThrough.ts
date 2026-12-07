import {
  CreatedRecord,
  CreateTransactionOptions,
  CreateTransactionUseCase,
  PreparedRecord,
} from '../../src/modules/transaction/application/createTransaction';
import { Transaction } from '../../src/modules/transaction/domain/transactionEntity';
import { Result, ResultHelper } from '../../src/shared/domain/types/Result';

type Execute = (transaction: Transaction, options?: CreateTransactionOptions) => Promise<Result<string>>;

/**
 * A create use case mocked by its `execute`, the way a test says what writing one record answers. The record writer
 * prepares the records of a phrase and writes them together (`prepare`, then `createPrepared`, #608); here both go
 * through the mock's `execute`: `prepare` answers what it answers — a refusal, a failure, a repeat (`onRepeat`) — and
 * `createPrepared` gives each record the id it returned.
 */
export function writesThrough(mock: object): CreateTransactionUseCase {
  const ids = new WeakMap<Transaction, string>();
  const useCase = mock as { execute: Execute };
  const prepare = async (transaction: Transaction, options: CreateTransactionOptions = {}): Promise<Result<PreparedRecord>> => {
    let repeat: Transaction | undefined;
    const result = await useCase.execute(transaction, {
      ...options,
      onRepeat: existing => {
        repeat = existing;
        options.onRepeat?.(existing);
      },
    });
    if (!result.success) return result;
    if (repeat) return ResultHelper.success({ transaction, repeat: { ...repeat, id: repeat.id ?? result.data } });
    ids.set(transaction, result.data);
    return ResultHelper.success({ transaction });
  };
  const createPrepared = async (transactions: Transaction[]): Promise<Result<CreatedRecord[]>> =>
    ResultHelper.success(transactions.map(transaction => ({ id: ids.get(transaction)! })));
  // No accounts behind a mock: own money moved is never a transfer between two of them (QA 2026-12-07)
  const resolveAccount = (mock as { resolveAccount?: unknown }).resolveAccount ?? (async () => null);
  return Object.assign(mock, { prepare, createPrepared, resolveAccount }) as unknown as CreateTransactionUseCase;
}
