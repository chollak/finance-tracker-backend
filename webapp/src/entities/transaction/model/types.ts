// Re-export transaction types from shared
export type {
  Transaction,
  CreateTransactionDTO,
} from '@/shared/types';

import type { ApiSchema } from '@/shared/api';

/**
 * `GET /api/transactions/totals?from&to` (FT-111): income and real expenses of a period in сум minor units, by the one
 * totals service of the backend — dollars at the user's rate, records awaiting review and movements of own money apart.
 */
export type PeriodTotals = ApiSchema<'PeriodTotals'>;

/**
 * One of `GET /api/transactions/frequent` (FT-114): an expense written at least 3 times in the last 30 days with the
 * same category, note and amount — a quick chip over the composer writes it again in one tap.
 */
export type FrequentRecord = ApiSchema<'FrequentRecord'>;

/** What History is narrowed by (FT-116): the search text, one category, one account, one type. */
export interface HistoryQuery {
  text: string;
  categoryId: string | null;
  accountId: string | null;
  /** Only expenses or only income; null — both. */
  type: 'income' | 'expense' | null;
  /** «Проверить» (#765): only the records the parse was unsure of. Absent — all. */
  needsReview?: boolean;
}

/**
 * A sum in сум of records of both currencies: income adds, expenses subtract; dollars at the user's rate, each
 * record rounded to whole сум (money-model.md), and without a rate they are left out (`missingRate`).
 */
export type NetInUzs = Omit<HistorySummary, 'count'>;

/** Everything a search or a filter found, all pages (FilterChips.md: «2 операции · −109 000 сум»). */
export type HistorySummary = ApiSchema<'HistorySummary'>;

/**
 * A page of `GET /api/transactions` (FT-107, FT-116): records newest first, the next page's cursor (null on the
 * last page) and, on the first page of a search or a filter, what all of it found.
 */
export type HistoryPage = ApiSchema<'HistoryPage'>;
