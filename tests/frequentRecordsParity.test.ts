import fs from 'fs';
import path from 'path';
import { GetFrequentRecordsUseCase } from '../src/modules/transaction/application/getFrequentRecords';
import { TransactionRepository } from '../src/modules/transaction/domain/transactionRepository';
import { Transaction } from '../src/modules/transaction/domain/transactionEntity';

/**
 * #655: the iOS app counts the quick chips from the copy on the phone by the server's rule (`FREQUENT_RECORDS_RULE`).
 * One set of records, `tests/fixtures/frequentRecords.json`: the server picks `expected` from it here, and
 * `ios/KapelkaTests/QuickChipsTests.swift` holds the phone to the same answer — a change of the rule on one side fails
 * the other's test until both agree.
 */
interface FixtureRecord {
  id: string;
  date: string;
  type: string;
  semanticType: string;
  needsReview: boolean;
  categoryId: string | null;
  amountMinor: number;
  currency: string;
  description: string;
  accountId: string;
  createdAt: string;
  deletedAt?: string;
  isArchived?: boolean;
}

const fixture: { today: string; records: FixtureRecord[]; expected: unknown[] } = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'frequentRecords.json'), 'utf8')
);

function transaction(record: FixtureRecord): Transaction {
  return {
    id: record.id,
    date: record.date,
    type: record.type as Transaction['type'],
    semanticType: record.semanticType as Transaction['semanticType'],
    needsReview: record.needsReview,
    category: '',
    ...(record.categoryId ? { categoryId: record.categoryId } : {}),
    amount: record.amountMinor / 100,
    amountMinor: record.amountMinor,
    currency: record.currency as Transaction['currency'],
    description: record.description,
    accountId: record.accountId,
    createdAt: record.createdAt,
    userId: 'user',
    ...(record.deletedAt ? { deletedAt: record.deletedAt } : {}),
    ...(record.isArchived ? { isArchived: true } : {}),
  };
}

/** What `SqliteTransactionRepository.getByUserIdAndDateRange` reads: the days in range, not deleted or archived, newest first. */
function repositoryOf(records: readonly FixtureRecord[]): TransactionRepository {
  const all = records.map(transaction);
  return {
    getByUserIdAndDateRange: async (_userId: string, from: string, to: string) =>
      all
        .filter(record => !record.deletedAt && !record.isArchived && record.date >= from && record.date <= to)
        .sort((a, b) => (a.date === b.date ? 0 : a.date > b.date ? -1 : 1)),
  } as unknown as TransactionRepository;
}

describe('the quick chips of the server and of the phone (#655)', () => {
  it('the server picks the expected frequent expenses from the shared set', async () => {
    const result = await new GetFrequentRecordsUseCase(repositoryOf(fixture.records)).execute({ userId: 'user', today: fixture.today });

    expect(result.success).toBe(true);
    expect(result.success && result.data.items).toEqual(fixture.expected);
  });
});
