import { Transaction } from '../../transaction/domain/transactionEntity';
import { ConfirmedRecord, PaymentHistory } from '../domain/paymentHistory';

/** How many of the newest records are looked through: months of a person's spending, a few milliseconds on SQLite. */
const RECENT_RECORDS = 1000;

/**
 * `PaymentHistory` (#920) over the user's records and categories: the newest records with a merchant, an account and a
 * visible category, without «!».
 */
export function confirmedRecordsFrom(
  records: (userId: string, limit: number) => Promise<Transaction[]>,
  categories: (userId: string) => Promise<ReadonlyArray<{ id: string; isHidden: boolean }>>
): PaymentHistory {
  return {
    async confirmedRecords(userId: string): Promise<ConfirmedRecord[]> {
      const [recent, own] = await Promise.all([records(userId, RECENT_RECORDS), categories(userId)]);
      const visible = new Set(own.filter(category => !category.isHidden).map(category => category.id));
      const confirmed: ConfirmedRecord[] = [];
      for (const record of recent) {
        const merchant = record.merchant?.trim();
        if (record.needsReview || record.type !== 'expense' || !merchant || !record.accountId) continue;
        if (!record.categoryId || !visible.has(record.categoryId) || record.amountMinor === undefined) continue;
        confirmed.push({
          merchant, categoryId: record.categoryId, accountId: record.accountId, amountMinor: record.amountMinor,
          currency: record.currency ?? 'UZS',
        });
      }
      return confirmed;
    },
  };
}
