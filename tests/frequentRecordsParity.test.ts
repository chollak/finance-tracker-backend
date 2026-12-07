import fs from 'fs';
import path from 'path';
import { GetFrequentRecordsUseCase } from '../src/modules/transaction/application/getFrequentRecords';
import { TransactionRepository } from '../src/modules/transaction/domain/transactionRepository';
import { Transaction } from '../src/modules/transaction/domain/transactionEntity';

/**
 * #655: the iOS app counts the quick chips from the copy on the phone by the server's rule (`FREQUENT_RECORDS_RULE`).
 * Sets of records, `tests/fixtures/frequentRecords.json`: the server picks each set's `expected` here, and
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
  /** `telegram` when absent, as the phone's test reads it. */
  source?: string;
}

interface FixtureSet {
  name: string;
  today: string;
  records: FixtureRecord[];
  expected: unknown[];
}

const fixture: { sets: FixtureSet[] } = JSON.parse(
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
    source: (record.source ?? 'telegram') as Transaction['source'],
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
  it.each(fixture.sets.map(set => [set.name, set] as const))('the server picks the expected chips: %s', async (_name, set) => {
    const result = await new GetFrequentRecordsUseCase(repositoryOf(set.records)).execute({ userId: 'user', today: set.today });

    expect(result.success).toBe(true);
    expect(result.success && result.data.items).toEqual(set.expected);
  });
});
